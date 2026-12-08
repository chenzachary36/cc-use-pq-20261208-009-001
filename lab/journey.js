import {chromium} from 'playwright-core';
import {access} from 'node:fs/promises';
import {startMill} from '../mill/server.js';
import {analyzePixels} from '../workbench/tools/histogram.js';
import {renderTile,fabricLayout,renderOverview} from '../mill/pattern.js';
import {clampWindow,tilesInWindow,fabricPoint,markFabric} from '../workbench/fabric.js';
import {observe,browserEntries,parseTimeline} from './trace.js';

const executable = '/ms-playwright/chromium-1194/chrome-linux/chrome';

export async function launch() {
  await access(executable);
  return chromium.launch({executablePath:executable,headless:true,
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking'],timeout:15000});
}

function check(actual,expected,info) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(info + '：' + JSON.stringify(actual) + ' != ' + JSON.stringify(expected));
  }
}

async function newStudio(context,source,workload,station,errors) {
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror',error => errors.push(error.message));
  page.on('requestfailed',request => errors.push(request.url() + ' ' + request.failure()?.errorText));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
  await cdp.send('Network.emulateNetworkConditions',{
    offline:false,latency:workload.latency,
    downloadThroughput:workload.throughput * 125,uploadThroughput:workload.throughput * 125,
  });
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:workload.cpu});
  await page.addInitScript(observe);
  const response = await page.goto(source.url + station,{waitUntil:'domcontentloaded'});
  check(await response.headerValue('x-loom-build'),source.manifest.id,'构建身份');
  await page.waitForFunction(() => document.body.dataset.ready === 'true');
  check(await page.locator('#tiles button').count(),source.roll.tiles.length,'图块目录');
  return page;
}

async function runStep(page,segments,step,run) {
  const begin = await page.evaluate(() => performance.now());
  const result = await run();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const end = await page.evaluate(() => performance.now());
  segments.push({step,begin,end});
  return result;
}

async function canvasCenter(page) {
  return page.locator('#swatch').evaluate(canvas => {
    const pixel = canvas.getContext('2d').getImageData(
      Math.floor(canvas.width / 2),Math.floor(canvas.height / 2),1,1).data;
    return [canvas.width,canvas.height,pixel[0],pixel[1],pixel[2],pixel[3]];
  });
}

async function canvasPixel(page,selector,x,y) {
  return page.evaluate(([sel,px,py]) => {
    const canvas = document.querySelector(sel);
    return [...canvas.getContext('2d').getImageData(px,py,1,1).data];
  },[selector,x,y]);
}

async function markVisible(page,selector,layout,mark) {
  const {u,v} = markFabric(layout,mark);
  return page.evaluate(([sel,x,y]) => {
    const canvas = document.querySelector(sel);
    const cx = Math.round(x);
    const cy = Math.round(y);
    const x0 = Math.max(0,cx - 4);
    const y0 = Math.max(0,cy - 4);
    const width = Math.min(canvas.width - x0,9);
    const height = Math.min(canvas.height - y0,9);
    if (width <= 0 || height <= 0) return false;
    const data = canvas.getContext('2d').getImageData(x0,y0,width,height).data;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 200 && data[i + 1] > 150 && data[i + 2] < 120) return true;
    }
    return false;
  },[selector,u / layout.overview.scale,v / layout.overview.scale]);
}

function cssPoint(start,size,pixels,target) {
  const map = value => Math.floor((value - start) / size * pixels);
  let candidate = Math.round(start + (target + 0.5) * size / pixels);
  while (map(candidate) < target) candidate++;
  while (map(candidate) > target) candidate--;
  return candidate;
}

async function fabricClick(page,u,v,scale) {
  const view = page.locator('#fabric');
  await view.scrollIntoViewIfNeeded();
  const box = await view.boundingBox();
  const info = await view.evaluate(node => ({
    width:node.width,height:node.height,mode:node.dataset.mode,
    window:node.dataset.window?.split(',').map(Number),
  }));
  let ix;
  let iy;
  if (info.mode === 'zoom') {
    ix = u - info.window[0];
    iy = v - info.window[1];
  } else {
    ix = Math.floor(u / scale);
    iy = Math.floor(v / scale);
  }
  const cx = cssPoint(box.x,box.width,info.width,ix);
  const cy = cssPoint(box.y,box.height,info.height,iy);
  await page.mouse.click(cx,cy);
  const hx = Math.floor((cx - box.x) / box.width * info.width);
  const hy = Math.floor((cy - box.y) / box.height * info.height);
  if (info.mode === 'zoom') return {u:info.window[0] + hx,v:info.window[1] + hy};
  return {u:hx * scale,v:hy * scale};
}

async function inspect(page,tile,roll) {
  await page.locator('[data-tile="' + tile.id + '"]').first().click();
  await page.waitForFunction(id => {
    const canvas = document.querySelector('#swatch');
    return canvas.dataset.tile === id && canvas.dataset.ready === 'true';
  },tile.id);
  const value = renderTile(roll,tile.id)[Math.floor(tile.height / 2) * tile.width + Math.floor(tile.width / 2)];
  check(await canvasCenter(page),[tile.width,tile.height,value,value,value,255],'实际可见图块像素');
  const swatch = page.locator('#swatch');
  await swatch.scrollIntoViewIfNeeded();
  await swatch.click({position:{x:36,y:32}});
  check(await page.locator('#mark-count').getAttribute('data-amount'),'1','实际标记数量');
  return {tile:tile.id,center:value};
}

async function analyze(page,tile,roll) {
  await page.locator('#analysis-open').click();
  await page.waitForFunction(() => document.querySelector('#analysis-result')?.dataset.ready === 'true');
  const expected = analyzePixels(renderTile(roll,tile.id),tile.width,tile.height,45).flagged;
  check(Number(await page.locator('#analysis-result').getAttribute('data-flagged')),expected,'后台分析');
  check(await page.locator('.histogram span').count(),16,'直方图区间');
  return expected;
}

async function survey(page,source) {
  const layout = fabricLayout(source.roll);
  const tilesBefore = source.requests.filter(row => row.path.startsWith('/tiles/')).length;
  const overviewBefore = source.requests.filter(row => row.path.startsWith('/overview/')).length;
  await page.locator('#overview-open').click();
  await page.waitForFunction(() => {
    const view = document.querySelector('#fabric');
    return view?.dataset.mode === 'overview' && view?.dataset.ready === 'true';
  });
  const size = await page.locator('#fabric').evaluate(node => [node.width,node.height]);
  check(size,[layout.overview.width,layout.overview.height],'全览画布尺寸');
  const expected = renderOverview(source.roll);
  const cx = Math.floor(layout.overview.width / 2);
  const cy = Math.floor(layout.overview.height / 2);
  const value = expected[cy * layout.overview.width + cx];
  check(await canvasPixel(page,'#fabric',cx,cy),[value,value,value,255],'全览实际可见像素');
  check(source.requests.filter(row => row.path.startsWith('/tiles/')).length,tilesBefore,'首看全览不得请求原始图块');
  check(source.requests.filter(row => row.path.startsWith('/overview/')).length,overviewBefore + 1,'全览仅请求一次低倍图');
  return {width:size[0],height:size[1],pixel:value};
}

async function zoom(page,source) {
  const layout = fabricLayout(source.roll);
  const corner = {u:layout.tiles[0].width,v:layout.tiles[0].height};
  const rect = clampWindow(layout,corner.u,corner.v);
  const needed = tilesInWindow(layout,rect).map(tile => tile.id);
  const fetched = new Set(source.requests.filter(row => row.path.startsWith('/tiles/'))
    .map(row => row.path.split('/').pop()));
  const requestsBefore = source.requests.length;
  await fabricClick(page,corner.u,corner.v,layout.overview.scale);
  const guarded = await page.evaluate(() => {
    const view = document.querySelector('#fabric');
    if (view.dataset.ready === 'true') return 'late';
    view.click();
    return document.querySelector('#mark-count').dataset.amount;
  });
  check(guarded,'1','细节未就绪时近似点不得成为标记');
  await page.waitForFunction(() => {
    const view = document.querySelector('#fabric');
    return view?.dataset.mode === 'zoom' && view?.dataset.ready === 'true';
  });
  check(await page.locator('#fabric').getAttribute('data-tiles'),needed.join(','),'局部窗口图块');
  check(await page.locator('#mark-count').getAttribute('data-amount'),'1','未确认位置不入标记');
  const requested = source.requests.slice(requestsBefore)
    .filter(row => row.path.startsWith('/tiles/')).map(row => row.path.split('/').pop());
  check([...requested].sort(),needed.filter(id => !fetched.has(id)).sort(),'放大只取得必要局部图块');
  await page.locator('#classify').selectOption('stain');
  const bHit = await fabricClick(page,corner.u + 12,corner.v + 12,layout.overview.scale);
  const bPoint = fabricPoint(layout,bHit.u,bHit.v);
  const markB = {tile:bPoint.tile,kind:'stain',x:bPoint.x,y:bPoint.y};
  check(await page.locator('#mark-count').getAttribute('data-amount'),'2','接缝一侧标记');
  await page.locator('#zoom-out').click();
  await page.waitForFunction(() => {
    const view = document.querySelector('#fabric');
    return view?.dataset.mode === 'overview' && view?.dataset.ready === 'true';
  });
  if (!await markVisible(page,'#fabric',layout,markB)) throw new Error('全览未保留同一标记位置');
  await page.locator('#undo').click();
  check(await page.locator('#mark-count').getAttribute('data-amount'),'1','跨视图撤销标记');
  if (await markVisible(page,'#fabric',layout,markB)) throw new Error('撤销后全览仍显示标记');
  const cachedBefore = source.requests.length;
  await fabricClick(page,corner.u,corner.v,layout.overview.scale);
  await page.waitForFunction(() => {
    const view = document.querySelector('#fabric');
    return view?.dataset.mode === 'zoom' && view?.dataset.ready === 'true';
  });
  check(source.requests.slice(cachedBefore).filter(row => row.path.startsWith('/tiles/')).length,0,'已缓存局部不得重复请求');
  const bAgain = await fabricClick(page,corner.u + 12,corner.v + 12,layout.overview.scale);
  check(bAgain,bHit,'同一位置命中坐标一致');
  check(await page.locator('#mark-count').getAttribute('data-amount'),'2','恢复接缝一侧标记');
  await page.locator('#classify').selectOption('break');
  const aHit = await fabricClick(page,corner.u - 12,corner.v - 12,layout.overview.scale);
  const aPoint = fabricPoint(layout,aHit.u,aHit.v);
  const markA = {tile:aPoint.tile,kind:'break',x:aPoint.x,y:aPoint.y};
  check(await page.locator('#mark-count').getAttribute('data-amount'),'3','跨接缝另一侧标记');
  await page.locator('#zoom-out').click();
  await page.waitForFunction(() => {
    const view = document.querySelector('#fabric');
    return view?.dataset.mode === 'overview' && view?.dataset.ready === 'true';
  });
  for (const mark of [markB,markA]) {
    if (!await markVisible(page,'#fabric',layout,mark)) {
      throw new Error('切换倍率后标记丢失 ' + JSON.stringify(mark));
    }
  }
  check(await page.locator('#mark-count').getAttribute('data-amount'),'3','跨倍率标记不重复');
  return {tiles:needed,requested:[...requested].sort(),marks:[markB,markA]};
}

async function submit(page,source,tile,zoomMarks=[]) {
  await page.locator('#submit').click();
  await page.waitForFunction(() => Boolean(document.querySelector('#status').dataset.receipt));
  const id = await page.locator('#status').getAttribute('data-receipt');
  const record = source.records.get(id);
  check(record.state,'submitted','已保存学生提交');
  check(record.marks.length,1 + zoomMarks.length,'保存标记');
  check(record.marks[0].tile,tile.id,'保存图块身份');
  check(record.marks.slice(1),zoomMarks,'跨视图标记保持原始位置和类别');
  return {id,marks:record.marks};
}

async function review(page,source,id,tile) {
  await page.locator('#review-open').click();
  await page.locator('[data-review]').click();
  await page.waitForFunction(id => document.querySelector('#review-detail')?.dataset.record === id,id);
  await page.locator('[data-preview="' + tile.id + '"]').click();
  await page.waitForFunction(id => document.querySelector('#review-canvas')?.dataset.tile === id,tile.id);
  const submitted = source.records.get(id);
  const layout = fabricLayout(source.roll);
  await page.locator('#review-fabric').click();
  await page.waitForFunction(() => document.querySelector('#review-overview')?.dataset.ready === 'true');
  for (const mark of submitted.marks) {
    if (!await markVisible(page,'#review-overview',layout,mark)) {
      throw new Error('教师全览与提交标记不一致 ' + JSON.stringify(mark));
    }
  }
  const target = submitted.marks[Math.min(1,submitted.marks.length - 1)];
  const index = submitted.marks.indexOf(target);
  await page.locator('[data-locate="' + index + '"]').click();
  await page.waitForFunction(() => document.querySelector('#review-zoom')?.dataset.ready === 'true');
  const zoomTiles = (await page.locator('#review-zoom').getAttribute('data-tiles')).split(',');
  if (!zoomTiles.includes(target.tile)) throw new Error('教师定位窗口缺少标记所在图块');
  const shape = source.roll.tiles.find(item => item.id === target.tile);
  const value = renderTile(source.roll,target.tile)[target.y * shape.width + target.x];
  const placed = layout.tiles.find(item => item.id === target.tile);
  const win = (await page.locator('#review-zoom').getAttribute('data-window')).split(',').map(Number);
  const pixel = await canvasPixel(page,'#review-zoom',placed.x + target.x - win[0],placed.y + target.y - win[1]);
  check(pixel,[value,value,value,255],'教师复核到原始布面像素');
  await page.locator('#teacher-note').fill('样本复核完成');
  await page.locator('#decision-accepted').click();
  await page.locator('#review-list [data-state="accepted"]').waitFor();
  const record = source.records.get(id);
  check(record.revision,2,'复核后版本');
  check(record.decision.note,'样本复核完成','复核备注');
  check(record.marks,submitted.marks,'复核后标记证据不变');
  return record.state;
}

async function capture(page,source,segments) {
  const raw = await page.evaluate(browserEntries);
  return parseTimeline(raw,source.url,source.manifest,segments);
}

export async function runJourney(browser,folder,workload,sequence) {
  const source = await startMill(folder,workload);
  let context;
  try {
    context = await browser.newContext({
      viewport:{width:workload.width,height:workload.height},serviceWorkers:'block',
    });
    await context.route('**/*',route => new URL(route.request().url()).origin === source.url ?
      route.continue() : route.abort());
    const errors = [];
    const page = await newStudio(context,source,workload,
      workload.actions.includes('review') ? '/review' : '/',errors);
    const ready = await page.evaluate(() => performance.getEntriesByName('studio-ready')[0].startTime);
    const segments = [{step:'home',begin:0,end:ready}];
    const tile = source.roll.tiles[workload.tile - 1];
    const observed = {roll:source.roll.id};
    let submission;
    for (const action of workload.actions) {
      if (action === 'inspect') {
        observed.inspect = await runStep(page,segments,'inspect',() => inspect(page,tile,source.roll));
      } else if (action === 'analyze') {
        observed.flagged = await runStep(page,segments,'analysis',() => analyze(page,tile,source.roll));
      } else if (action === 'survey') {
        observed.survey = await runStep(page,segments,'survey',() => survey(page,source));
      } else if (action === 'zoom') {
        observed.zoom = await runStep(page,segments,'zoom',() => zoom(page,source));
      } else if (action === 'submit') {
        submission = await runStep(page,segments,'submit',() => submit(page,source,tile,observed.zoom?.marks ?? []));
        observed.mark = submission.marks[0];
        observed.marks = submission.marks;
      } else if (action === 'review') {
        observed.review = await runStep(page,segments,'teacher',() => review(page,source,submission.id,tile));
      }
    }
    const timeline = await capture(page,source,segments);
    if (errors.length) throw new Error('浏览器异常 ' + errors.join(' / '));
    const http = source.requests.map(({path,method,status,bytes,elapsed}) => ({path,method,status,bytes,elapsed}));
    return {
      build:source.manifest.id,mode:source.manifest.mode,workload:workload.name,sequence,
      browser:browser.version(),observed,timeline,http,
      workerBytes:http.filter(item => item.path === '/' + source.manifest.worker)
        .reduce((sum,item) => sum + item.bytes,0),
    };
  } finally {
    try {
      if (context) await context.close();
    } finally {
      await source.close();
    }
  }
}

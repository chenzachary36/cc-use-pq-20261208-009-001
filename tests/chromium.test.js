import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {audit,verifyReport,summarize,distribution,evaluate,compare} from '../lab/audit.js';
import {compile} from '../lab/publish.js';
import {startMill} from '../mill/server.js';
import {launch,runJourney} from '../lab/journey.js';
import {workload} from '../lab/workloads.js';
import {totals} from '../lab/trace.js';
import {fabricLayout,renderTile} from '../mill/pattern.js';

let dir,report,reportDir;
const scenarios=[
  {name:'handheld',version:'twill',actions:['inspect','survey','zoom','submit'],width:390,height:760,cpu:2},
  {name:'full-cycle',version:'plain',actions:['inspect','analyze','survey','zoom','submit','review'],tile:2},
  {name:'clean',version:'dense',actions:['inspect','analyze'],tile:1},
];
before(async()=>{
  dir=await mkdtemp(path.join(os.tmpdir(),'loom-browser-'));
  const result=await audit({workloads:scenarios,output:dir});
  report=result.report;
  reportDir=result.directory;
});
after(()=>rm(dir,{recursive:true,force:true}));

test('Chromium paints grayscale tiles, records annotations and reviews only activated chunks',()=>{
  const [eager,split]=report.evidence;
  assert.equal(report.results.length,2);
  assert.ok(report.comparison.initialGzipDelta<0);
  assert.equal(eager.manifest.worker,split.manifest.worker);
  for(const [i,item] of split.samples.entries()) {
    assert.equal(item.browser,eager.samples[i].browser);
    assert.deepEqual(item.observed,eager.samples[i].observed);
    assert.ok(item.timeline.resources.some(row=>row.name.startsWith('tiles/')&&row.decoded>90000));
    assert.ok(item.timeline.resources.some(row=>row.name===split.manifest.shell&&row.step==='home'));
    assert.ok(item.http.every(row=>row.status===200||row.status===204));
    assert.ok(item.timeline.navigation>0);
  }
  const [manual,full,clean]=split.samples;
  assert.equal(manual.observed.mark.tile,'swatch-02');
  assert.equal(manual.observed.flagged,undefined);
  assert.equal(manual.workerBytes,0);
  assert.ok(!manual.timeline.resources.some(row=>[split.manifest.features.review,split.manifest.features.analysis].includes(row.name)));
  const surveyRes=manual.timeline.resources.filter(row=>row.step==='survey');
  assert.ok(surveyRes.some(row=>row.name==='overview/twill-8'));
  assert.ok(!surveyRes.some(row=>row.name.startsWith('tiles/')),'首看全览不应下载原始图块');
  const zoomRes=manual.timeline.resources.filter(row=>row.step==='zoom'&&row.name.startsWith('tiles/'))
    .map(row=>row.name.split('/').pop()).sort();
  assert.deepEqual(zoomRes,['swatch-04','swatch-05'],'放大只取得必要局部');
  assert.deepEqual(manual.observed.zoom.tiles,['swatch-01','swatch-02','swatch-04','swatch-05']);
  assert.equal(manual.observed.marks.length,3);
  assert.deepEqual(manual.observed.zoom.marks.map(mark=>[mark.tile,mark.kind]),
    [['swatch-05','stain'],['swatch-01','break']],'跨接缝标记保留原始位置和类别');
  assert.ok(manual.observed.zoom.marks.every(mark=>mark.x>=0&&mark.y>=0));
  assert.equal(full.observed.review,'accepted');
  assert.ok(full.observed.flagged>300);
  assert.ok(full.workerBytes>0);
  assert.ok(full.timeline.resources.some(row=>row.name===split.manifest.features.analysis&&row.step==='analysis'));
  assert.ok(full.timeline.resources.some(row=>row.name===split.manifest.features.review&&row.step==='teacher'));
  assert.ok(full.timeline.resources.some(row=>row.name==='overview/plain-8'&&row.step==='survey'));
  assert.equal(full.http.filter(row=>row.method==='POST').length,2);
  assert.equal(clean.observed.flagged,0);
  assert.equal(clean.observed.mark,undefined);
  assert.ok(!clean.http.some(row=>row.path==='/api/submissions'));
});

test('actual report preserves raw observations and catches inconsistencies',async()=>{
  const stored=JSON.parse(await readFile(path.join(reportDir,'report.json'),'utf8'));
  assert.deepEqual(stored,report);
  assert.deepEqual(verifyReport(stored),report.results);
  const view=await readFile(path.join(reportDir,'summary.txt'),'utf8');
  assert.match(view,/布面质检/);
  assert.equal(view,summarize(report));
  assert.ok((await readdir(dir)).every(name=>!name.startsWith('.report-')));
  const wrong=structuredClone(stored);
  wrong.passed=!wrong.passed;
  assert.throws(()=>verifyReport(wrong),/整体结论/);
  const badWorker=structuredClone(stored);
  const worker=badWorker.evidence[1].manifest.worker;
  badWorker.evidence[1].samples[1].http=badWorker.evidence[1].samples[1].http.filter(item=>item.path!=='/'+worker);
  assert.throws(()=>verifyReport(badWorker),/Worker 请求/);
  const missing=structuredClone(stored);
  missing.evidence[1].samples.pop();
  assert.throws(()=>verifyReport(missing),/样本不完整/);
  const size=structuredClone(stored);
  size.results[0].build.initialGzip++;
  assert.throws(()=>verifyReport(size),/预算结果/);
});

test('budget distribution uses complete populations and keeps failed byte targets visible',()=>{
  const release=report.evidence[1];
  const work=report.results[1].scenarios.map(item=>item.work);
  const failed=evaluate(release.manifest,work,release.samples,{homeBytes:1,initialGzip:1});
  assert.equal(failed.passed,false);
  assert.ok(failed.scenarios.every(item=>item.gates.find(row=>row.metric==='homeBytes').value>90000));
  assert.ok(failed.scenarios[0].gates.some(row=>row.metric==='homeBytes'&&!row.passed));
  assert.ok(failed.checks.some(row=>row.metric==='initialGzip'&&!row.passed));
  assert.equal(distribution([3,7,9,2,10]).median,7);
  assert.equal(distribution([3,7,9,2,10]).p90,10);
  assert.throws(()=>distribution([]),/有效样本/);
  assert.throws(()=>distribution([1,-2]),/有效样本/);
  assert.throws(()=>evaluate(release.manifest,work,[...release.samples,release.samples[0]],{}),/重复/);
  const different=structuredClone(report.results[1]);
  different.scenarios[0].browser='wrong';
  assert.throws(()=>compare(report.results[0],different,report.evidence[0].samples,release.samples),/浏览器/);
  const differentMark=structuredClone(release.samples);
  differentMark[0].observed.mark.x++;
  assert.throws(()=>compare(report.results[0],report.results[1],report.evidence[0].samples,differentMark),/操作结果/);
  assert.ok(totals(release.samples[1]).teacherBytes>0);
});

test('manual instrument supports multi-tile marks, undo, analysis then new tile',async()=>{
  const root=path.join(dir,'manual');
  await compile(root);
  const service=await startMill(root,{tileDelay:35});
  const browser=await launch();
  try {
    const page=await browser.newPage({viewport:{width:420,height:720}});
    await page.goto(service.url);
    await page.waitForFunction(()=>document.body.dataset.ready==='true');
    assert.equal(await page.locator('#review-open').count(),0);
    const swatch=page.locator('#swatch');
    await swatch.click({position:{x:40,y:30}});
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'1');
    await page.locator('#tiles [data-tile="swatch-02"]').click();
    await page.waitForFunction(()=>document.querySelector('#swatch').dataset.tile==='swatch-02');
    await page.locator('#classify').selectOption('stain');
    await swatch.click({position:{x:40,y:35}});
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'2');
    await page.locator('#undo').click();
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'1');
    await page.locator('#analysis-open').click();
    await page.waitForFunction(()=>document.querySelector('#analysis-result')?.dataset.ready==='true');
    const before=Number(await page.locator('#analysis-result').getAttribute('data-flagged'));
    await page.locator('#threshold').fill('100');
    await page.locator('#run-analysis').click();
    await page.waitForFunction(()=>document.querySelector('#analysis-result')?.dataset.ready==='true');
    const after=Number(await page.locator('#analysis-result').getAttribute('data-flagged'));
    assert.ok(before>after);
    await page.locator('#tiles [data-tile="swatch-03"]').click();
    await page.waitForFunction(()=>document.querySelector('#swatch').dataset.tile==='swatch-03');
    assert.equal(await page.locator('#analysis-result').count(),0);
    await page.locator('#submit').click();
    await page.waitForFunction(()=>document.querySelector('#status').dataset.receipt);
    const id=await page.locator('#status').getAttribute('data-receipt');
    assert.deepEqual(service.records.get(id).marks.map(item=>item.tile),['swatch-01']);
    const teacher=await browser.newPage();
    await teacher.goto(service.url+'/review');
    await teacher.waitForFunction(()=>document.body.dataset.ready==='true');
    await teacher.locator('#review-open').click();
    await teacher.locator('[data-review]').click();
    await teacher.locator('#teacher-note').fill('请复核标记位置');
    await teacher.locator('#decision-needs-work').click();
    await teacher.locator('[data-state="needs-work"]').waitFor();
    await teacher.locator('#review-filter').selectOption('submitted');
    await teacher.waitForFunction(()=>document.querySelector('#review-list').dataset.total==='0');
    assert.equal(service.records.get(id).state,'needs-work');
  } finally {
    await browser.close();
    await service.close();
  }
});

test('fabric view composes seam window, guards unconfirmed points and keeps tile practice',async()=>{
  const root=path.join(dir,'fabric');
  await compile(root);
  const service=await startMill(root,{tileDelay:60});
  const browser=await launch();
  try {
    const page=await browser.newPage({viewport:{width:1000,height:800}});
    await page.goto(service.url);
    await page.waitForFunction(()=>document.body.dataset.ready==='true');
    const layout=fabricLayout(service.roll);
    const clickFabric=(u,v)=>page.evaluate(([u,v,scale])=>{
      const c=document.querySelector('#fabric');
      const r=c.getBoundingClientRect();
      let ix,iy;
      if(c.dataset.mode==='zoom'){const w=c.dataset.window.split(',').map(Number);ix=u-w[0];iy=v-w[1];}
      else{ix=u/scale;iy=v/scale;}
      c.dispatchEvent(new MouseEvent('click',{clientX:r.left+(ix+0.5)*r.width/c.width,clientY:r.top+(iy+0.5)*r.height/c.height}));
    },[u,v,layout.overview.scale]);
    const tilesRequested=()=>service.requests.filter(row=>row.path.startsWith('/tiles/')).length;
    const markAt=(x,y)=>page.evaluate(([cx,cy])=>{
      const c=document.querySelector('#fabric');
      const d=c.getContext('2d').getImageData(cx-4,cy-4,9,9).data;
      for(let i=0;i<d.length;i+=4) if(d[i]>200&&d[i+1]>150&&d[i+2]<120) return true;
      return false;
    },[x,y]);
    const before=tilesRequested();
    await page.locator('#overview-open').click();
    await page.waitForFunction(()=>document.querySelector('#fabric').dataset.ready==='true');
    assert.equal(tilesRequested(),before,'全览不得请求原始图块');
    const corner={u:layout.tiles[0].width,v:layout.tiles[0].height};
    await clickFabric(corner.u,corner.v);
    await page.waitForFunction(()=>document.querySelector('#fabric').dataset.mode==='zoom'&&document.querySelector('#fabric').dataset.ready==='true');
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'0','放大本身不产生标记');
    assert.equal(await page.locator('#fabric').getAttribute('data-tiles'),'swatch-01,swatch-02,swatch-04,swatch-05');
    const win=(await page.locator('#fabric').getAttribute('data-window')).split(',').map(Number);
    const pixel=(u,v)=>page.evaluate(([x,y])=>[...document.querySelector('#fabric').getContext('2d').getImageData(x,y,1,1).data],[u-win[0],v-win[1]]);
    const raw=(id,x,y)=>{const t=service.roll.tiles.find(item=>item.id===id);return renderTile(service.roll,id)[y*t.width+x];};
    const p1=raw('swatch-01',200,200);
    assert.deepEqual(await pixel(200,200),[p1,p1,p1,255],'窗口左侧为原始图块像素');
    const p2=raw('swatch-05',16,12);
    assert.deepEqual(await pixel(400,300),[p2,p2,p2,255],'窗口接缝另一侧为原始图块像素');
    await page.locator('#zoom-out').click();
    await page.waitForFunction(()=>document.querySelector('#fabric').dataset.mode==='overview'&&document.querySelector('#fabric').dataset.ready==='true');
    await clickFabric(700,700);
    await page.evaluate(()=>document.querySelector('#fabric').click());
    await page.waitForFunction(()=>document.querySelector('#fabric').dataset.mode==='zoom'&&document.querySelector('#fabric').dataset.ready==='true');
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'0','细节未就绪时近似点不得入标记');
    await clickFabric(720,710);
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'1','就绪后确认为原始位置');
    await page.locator('#zoom-out').click();
    await page.waitForFunction(()=>document.querySelector('#fabric').dataset.mode==='overview'&&document.querySelector('#fabric').dataset.ready==='true');
    assert.ok(await markAt(180,178),'全览按布面坐标显示同一标记');
    await page.locator('#fabric-close').click();
    assert.ok(await page.locator('#swatch').isVisible());
    await page.locator('#tiles [data-tile="swatch-02"]').click();
    await page.waitForFunction(()=>document.querySelector('#swatch').dataset.tile==='swatch-02'&&document.querySelector('#swatch').dataset.ready==='true');
    await page.locator('#swatch').click({position:{x:30,y:30}});
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'2','单图块练习继续可用');
    await page.locator('#undo').click();
    await page.locator('#undo').click();
    assert.equal(await page.locator('#mark-count').getAttribute('data-amount'),'0');
  } finally {
    await browser.close();
    await service.close();
  }
});

test('actual viewport and delay change stage timing while preserving selected tile identity',async()=>{
  const root=path.join(dir,'slow');
  await compile(root);
  const browser=await launch();
  try {
    const scenario=workload({name:'slower-tile',actions:['inspect','analyze'],tile:3,tileDelay:180,width:390,height:744});
    const value=await runJourney(browser,root,scenario,1);
    const image=value.http.find(row=>row.path.endsWith('/swatch-03'));
    assert.equal(value.observed.inspect.tile,'swatch-03');
    assert.ok(image.bytes>100000);
    assert.ok(image.elapsed>=170);
    assert.ok(totals(value).inspectMs>=170);
    assert.equal(value.timeline.segments.map(row=>row.step).join(','),'home,inspect,analysis');
    assert.ok(value.timeline.marks.some(mark=>mark.name==='analysis-compute-end'));
  } finally {
    await browser.close();
  }
});

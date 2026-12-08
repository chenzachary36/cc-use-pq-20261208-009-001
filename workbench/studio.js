import {element,control,optionList,api,post,position,tileBytes,tileCanvas,overviewBytes,paint,paintOverview,paintWindow} from './view.js';
import {clampWindow,tilesInWindow,fabricPoint} from './fabric.js';

const root = document.querySelector('main');
const output = document.querySelector('#status');
const state = {roll:null,current:null,pixels:null,marks:[],selection:0,analysis:0,submission:null,
  view:'tile',fabricPixels:null,fabricRect:null,fabricToken:0};
const canvas = element('canvas','',{id:'swatch','aria-label':'练习布面'});
const fabric = element('canvas','',{id:'fabric','aria-label':'布面视图',hidden:true});
const tiles = element('nav','',{id:'tiles','aria-label':'练习图块'});
const classify = optionList('classify',[['break','断纱'],['stain','污点'],['knot','结节']]);
const controls = element('section','',{class:'controls'});
const survey = control('查看全览','overview-open');
const analysis = control('亮度分析','analysis-open');
const remove = control('撤销最后标记','undo');
const submit = control('提交复核','submit');
const review = control('教师复核','review-open');
const feedback = element('section','',{id:'workspace-tools'});
const student = element('input','',{id:'student',value:'student-demo',maxlength:60,'aria-label':'学生编号'});
const summary = element('output','标记 0 处',{id:'mark-count'});
const picture = element('section','',{class:'picture'});
const fabricMode = element('span','低倍全览',{id:'fabric-mode'});
const zoomOut = control('返回全览','zoom-out');
const fabricClose = control('返回图块','fabric-close');
const fabricBar = element('section','',{id:'fabric-bar',hidden:true});
fabricBar.append(fabricMode,zoomOut,fabricClose);
picture.append(canvas,fabric);
controls.append(survey,classify,analysis,remove,student,submit,summary);
if (document.body.dataset.station === 'review') controls.append(review);
root.append(tiles,controls,fabricBar,picture,feedback);

function updateVisibility() {
  const fabricView = state.view !== 'tile';
  canvas.hidden = fabricView;
  fabric.hidden = !fabricView;
  fabricBar.hidden = !fabricView;
  zoomOut.hidden = state.view !== 'zoom';
  fabricMode.textContent = state.view === 'zoom' ? '局部细节（原始像素）' : '低倍全览';
}

function redraw() {
  if (state.view === 'tile') {
    if (state.current && state.pixels) {
      paint(canvas,state.current,state.pixels,state.marks.filter(mark => mark.tile === state.current.id));
    }
  } else if (state.view === 'overview' && state.fabricPixels) {
    paintOverview(fabric,state.roll,state.fabricPixels,state.marks);
  }
  summary.textContent = '标记 ' + state.marks.length + ' 处';
  summary.dataset.amount = state.marks.length;
  remove.disabled = !state.marks.length || Boolean(state.submission?.sending);
  submit.disabled = Boolean(state.submission?.sending);
  analysis.disabled = state.view !== 'tile' || !state.pixels;
}

async function repaintZoom() {
  const rect = state.fabricRect;
  const needed = tilesInWindow(state.roll,rect);
  const images = new Map(await Promise.all(needed.map(async tile => [tile.id,await tileCanvas(state.roll.id,tile)])));
  paintWindow(fabric,state.roll,rect,images,state.marks);
}

async function selectTile(tile) {
  const selected = ++state.selection;
  ++state.analysis;
  ++state.fabricToken;
  state.view = 'tile';
  updateVisibility();
  state.current = tile;
  state.pixels = null;
  canvas.dataset.ready = 'false';
  feedback.replaceChildren();
  for (const button of tiles.querySelectorAll('button')) {
    button.setAttribute('aria-pressed',String(button.dataset.tile === tile.id));
  }
  output.textContent = '正在载入 ' + tile.id;
  performance.mark('tile-begin');
  try {
    const pixels = await tileBytes(state.roll.id,tile);
    if (selected !== state.selection) return;
    state.pixels = pixels;
    redraw();
    canvas.dataset.ready = 'true';
    canvas.dataset.tile = tile.id;
    output.textContent = '图块 ' + tile.id + ' 可标注';
    performance.mark('tile-end');
  } catch (error) {
    if (selected !== state.selection) return;
    canvas.dataset.ready = 'error';
    output.textContent = error.message;
  }
}

async function enterOverview() {
  const token = ++state.fabricToken;
  ++state.analysis;
  state.view = 'overview';
  state.fabricRect = null;
  updateVisibility();
  feedback.replaceChildren();
  fabric.dataset.mode = 'overview';
  fabric.dataset.ready = 'false';
  delete fabric.dataset.tiles;
  delete fabric.dataset.window;
  performance.mark('overview-begin');
  try {
    if (!state.fabricPixels) {
      output.textContent = '正在载入布面全览';
      state.fabricPixels = await overviewBytes(state.roll);
    }
    if (token !== state.fabricToken) return;
    redraw();
    fabric.dataset.ready = 'true';
    output.textContent = '全览可查看，点击布面放大局部';
    performance.mark('overview-end');
  } catch (error) {
    if (token !== state.fabricToken) return;
    fabric.dataset.ready = 'error';
    output.textContent = error.message;
  }
}

async function zoomTo(u,v) {
  const token = ++state.fabricToken;
  ++state.analysis;
  const rect = clampWindow(state.roll,u,v);
  state.view = 'zoom';
  state.fabricRect = rect;
  updateVisibility();
  feedback.replaceChildren();
  fabric.dataset.mode = 'zoom';
  fabric.dataset.ready = 'false';
  fabric.dataset.window = [rect.x,rect.y,rect.width,rect.height].join(',');
  const needed = tilesInWindow(state.roll,rect);
  fabric.dataset.tiles = needed.map(tile => tile.id).join(',');
  performance.mark('zoom-begin');
  output.textContent = '正在载入局部细节';
  try {
    await repaintZoom();
    if (token !== state.fabricToken) return;
    fabric.dataset.ready = 'true';
    output.textContent = '局部细节为原始像素，可标注';
    performance.mark('zoom-end');
  } catch (error) {
    if (token !== state.fabricToken) return;
    fabric.dataset.ready = 'error';
    output.textContent = error.message;
  }
}

function addMark(mark) {
  if (state.marks.length >= 120) {
    output.textContent = '每份练习最多 120 个标记';
    return;
  }
  if (!state.marks.some(item => item.tile === mark.tile && item.x === mark.x &&
      item.y === mark.y && item.kind === mark.kind)) {
    state.marks.push(mark);
    state.submission = null;
    redraw();
    if (state.view === 'zoom') void repaintZoom();
  }
}

canvas.addEventListener('click',event => {
  if (!state.pixels || state.submission?.sending) return;
  addMark({tile:state.current.id,kind:classify.value,
    ...position(canvas,event.clientX,event.clientY)});
});

fabric.addEventListener('click',event => {
  if (state.submission?.sending || fabric.dataset.ready !== 'true') return;
  const at = position(fabric,event.clientX,event.clientY);
  if (state.view === 'overview') {
    void zoomTo(at.x * state.roll.overview.scale,at.y * state.roll.overview.scale);
    return;
  }
  if (state.view === 'zoom' && state.fabricRect) {
    const hit = fabricPoint(state.roll,state.fabricRect.x + at.x,state.fabricRect.y + at.y);
    if (hit) addMark({tile:hit.tile,kind:classify.value,x:hit.x,y:hit.y});
  }
});

survey.addEventListener('click',() => void enterOverview());
zoomOut.addEventListener('click',() => void enterOverview());
fabricClose.addEventListener('click',() => {
  ++state.fabricToken;
  state.view = 'tile';
  state.fabricRect = null;
  updateVisibility();
  redraw();
});

remove.addEventListener('click',() => {
  if (state.submission?.sending) return;
  state.marks.pop();
  state.submission = null;
  redraw();
  if (state.view === 'zoom') void repaintZoom();
});

analysis.addEventListener('click',async () => {
  if (!state.pixels || state.view !== 'tile') return;
  const count = ++state.analysis;
  performance.mark('analysis-begin');
  try {
    const tool = await import('./tools/analysis.js');
    if (count !== state.analysis) return;
    tool.mountAnalysis(feedback,document.body.dataset.worker,state.current,state.pixels);
  } catch (error) {
    if (count === state.analysis) output.textContent = error.message;
  }
});

review.addEventListener('click',async () => {
  const count = ++state.analysis;
  performance.mark('review-begin');
  try {
    const tool = await import('./tools/reviewer.js');
    if (count !== state.analysis) return;
    tool.mountReview(feedback,state.roll);
  } catch (error) {
    if (count !== state.analysis) output.textContent = error.message;
  }
});

student.addEventListener('change',() => {
  if (!state.submission?.sending) state.submission = null;
});

submit.addEventListener('click',async () => {
  if (!state.roll || state.submission?.sending) return;
  if (!state.submission) {
    state.submission = {request:crypto.randomUUID(),student:student.value,roll:state.roll.id,marks:[...state.marks]};
  }
  const current = state.submission;
  current.sending = true;
  student.disabled = true;
  redraw();
  delete output.dataset.receipt;
  performance.mark('submit-begin');
  try {
    const receipt = await post('/api/submissions',{
      request:current.request,student:current.student,roll:current.roll,marks:current.marks,
    });
    output.dataset.receipt = receipt.id;
    output.textContent = '已提交 ' + receipt.marked + ' 个标记';
    performance.mark('submit-end');
  } catch (error) {
    output.textContent = error.message;
  } finally {
    current.sending = false;
    student.disabled = false;
    redraw();
  }
});

async function boot() {
  try {
    state.roll = await api('/api/roll');
    document.querySelector('#roll-title').textContent = state.roll.title;
    for (const tile of state.roll.tiles) {
      const choice = control(tile.id);
      choice.dataset.tile = tile.id;
      choice.addEventListener('click',() => selectTile(tile));
      tiles.append(choice);
    }
    redraw();
    await selectTile(state.roll.tiles[0]);
    if (canvas.dataset.ready !== 'true') throw new Error('首张图块无法显示');
    document.body.dataset.ready = 'true';
    performance.mark('studio-ready');
  } catch (error) {
    output.textContent = error.message;
    document.body.dataset.ready = 'error';
  }
}
void boot();

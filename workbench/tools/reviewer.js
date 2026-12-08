import {api,post,element,control,optionList,paint,tileBytes,tileCanvas,overviewBytes,paintOverview,paintWindow} from '../view.js';
import {clampWindow,tilesInWindow,markFabric} from '../fabric.js';

const statusNames = {submitted:'待复核',accepted:'通过','needs-work':'需改进'};

export function mountReview(container,roll) {
  const status = element('p','',{id:'review-status',role:'status'});
  const filter = optionList('review-filter',[['','全部'],...Object.entries(statusNames)]);
  const refresh = control('刷新记录','review-refresh');
  const list = element('section','',{id:'review-list'});
  const detail = element('section','',{id:'review-detail'});
  let generation = 0;
  let previews = 0;
  container.replaceChildren(element('h2','教师复核'),filter,refresh,status,list,detail);

  async function load() {
    const current = ++generation;
    detail.replaceChildren();
    status.textContent = '正在读取记录';
    try {
      const result = await api('/api/reviews?state=' + encodeURIComponent(filter.value));
      if (current !== generation) return;
      list.replaceChildren();
      for (const item of result) {
        const trigger = control('查看 ' + item.student);
        trigger.dataset.review = item.id;
        const row = element('div','',{class:'record','data-state':item.state});
        row.append(trigger,element('span',statusNames[item.state] + ' · ' + item.marked + ' 个标记'));
        list.append(row);
      }
      status.textContent = result.length + ' 条记录';
      list.dataset.total = String(result.length);
    } catch (error) {
      if (current === generation) status.textContent = error.message;
    }
  }

  function mountFabric(panel,item) {
    const overviewCanvas = element('canvas','',{id:'review-overview','aria-label':'提交布面全览'});
    const locate = element('div','',{id:'review-locate'});
    const zoomCanvas = element('canvas','',{id:'review-zoom',hidden:true,'aria-label':'标记原始细节'});
    panel.replaceChildren(overviewCanvas,locate,zoomCanvas);
    overviewCanvas.dataset.ready = 'false';
    let locates = 0;
    async function locateMark(mark) {
      const token = ++locates;
      const {u,v} = markFabric(roll,mark);
      const rect = clampWindow(roll,u,v);
      zoomCanvas.hidden = false;
      zoomCanvas.dataset.ready = 'false';
      zoomCanvas.dataset.window = [rect.x,rect.y,rect.width,rect.height].join(',');
      const needed = tilesInWindow(roll,rect);
      zoomCanvas.dataset.tiles = needed.map(tile => tile.id).join(',');
      try {
        const images = new Map(await Promise.all(needed.map(async tile => [tile.id,await tileCanvas(roll.id,tile)])));
        if (token !== locates) return;
        paintWindow(zoomCanvas,roll,rect,images,item.marks);
        zoomCanvas.dataset.ready = 'true';
      } catch (error) {
        if (token === locates) status.textContent = error.message;
      }
    }
    return (async () => {
      const pixels = await overviewBytes(roll);
      paintOverview(overviewCanvas,roll,pixels,item.marks);
      overviewCanvas.dataset.ready = 'true';
      item.marks.forEach((mark,index) => {
        const trigger = control('定位 ' + (index + 1) + ' · ' + mark.tile + ' · ' + mark.x + ',' + mark.y);
        trigger.dataset.locate = String(index);
        trigger.addEventListener('click',() => void locateMark(mark));
        locate.append(trigger);
      });
    })();
  }

  async function show(id) {
    const current = ++generation;
    try {
      const item = await api('/api/reviews/' + encodeURIComponent(id));
      if (current !== generation) return;
      detail.replaceChildren();
      detail.dataset.record = item.id;
      const figures = element('ul','',{id:'review-marks'});
      const canvas = element('canvas','',{id:'review-canvas',hidden:true});
      for (const mark of item.marks) {
        const toggle = control(mark.tile + ' · ' + mark.kind + ' · ' + mark.x + ',' + mark.y);
        toggle.dataset.preview = mark.tile;
        toggle.addEventListener('click',async () => {
          const preview = ++previews;
          try {
            const shape = roll.tiles.find(tile => tile.id === mark.tile);
            const pixels = await tileBytes(item.roll,shape);
            if (current !== generation || preview !== previews) return;
            paint(canvas,shape,pixels,item.marks.filter(value => value.tile === mark.tile));
            canvas.hidden = false;
            canvas.dataset.tile = shape.id;
          } catch (error) {
            if (current === generation && preview === previews) status.textContent = error.message;
          }
        });
        const row = element('li');
        row.append(toggle);
        figures.append(row);
      }
      const assessment = element('p',
        '匹配 ' + item.accuracy.matched + ' · 多标 ' + item.accuracy.extra + ' · 漏标 ' + item.accuracy.missed,
        {id:'review-assessment'});
      const fabricToggle = control('布面复核','review-fabric');
      const fabricPanel = element('section','',{id:'review-fabric-panel',hidden:true});
      fabricToggle.addEventListener('click',async () => {
        fabricPanel.hidden = false;
        fabricToggle.disabled = true;
        try {
          await mountFabric(fabricPanel,item);
        } catch (error) {
          status.textContent = error.message;
        }
      });
      detail.append(element('h3',item.student),assessment,figures,canvas,fabricToggle,fabricPanel);
      if (item.state === 'submitted') {
        const note = element('textarea','',{id:'teacher-note',maxlength:240,placeholder:'复核意见'});
        detail.append(note);
        for (const [value,label] of [['accepted','确认通过'],['needs-work','退回改进']]) {
          const decision = control(label,'decision-' + value);
          decision.addEventListener('click',async () => {
            decision.disabled = true;
            try {
              await post('/api/reviews/' + encodeURIComponent(id),
                {revision:item.revision,decision:value,note:note.value});
              if (current === generation) await load();
            } catch (error) {
              if (current === generation) {
                status.textContent = error.message;
                decision.disabled = false;
              }
            }
          });
          detail.append(decision);
        }
      } else {
        detail.append(element('p',statusNames[item.state] + ' ' + (item.decision?.note ?? '')));
      }
    } catch (error) {
      if (current === generation) status.textContent = error.message;
    }
  }
  list.addEventListener('click',event => {
    const id = event.target.closest('[data-review]')?.dataset.review;
    if (id) void show(id);
  });
  refresh.addEventListener('click',load);
  filter.addEventListener('change',load);
  void load();
}

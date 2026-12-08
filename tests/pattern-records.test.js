import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {makeRoll,overview,renderTile,renderOverview,fabricLayout,canonicalMarks,summarizeEvidence,versions} from '../mill/pattern.js';
import {clampWindow,tilesInWindow,fabricPoint,markFabric} from '../workbench/fabric.js';
import {openRecords,receipt} from '../mill/submissions.js';
import {analyzePixels} from '../workbench/tools/histogram.js';

const index = makeRoll({count:8});
const rough = index.tiles[1];
const mark = {tile:rough.id,kind:rough.witnesses[0].kind,x:rough.witnesses[0].x,y:rough.witnesses[0].y};
const request = (id='request-1',marks=[mark]) => ({roll:index.id,student:'groupA',request:id,marks});

test('public roll tiles expose dimensions but no solution witnesses and are deterministic',()=>{
  const info = overview(index);
  assert.equal(info.id,'plain-8');
  assert.equal(info.tiles.length,8);
  assert.equal(new Set(info.tiles.map(item=>item.id)).size,8);
  assert.ok(!JSON.stringify(info).includes('witness'));
  assert.ok(info.tiles.every(tile=>Number.isInteger(tile.width)&&Number.isInteger(tile.height)));
  assert.deepEqual(overview(makeRoll()),info);
  assert.deepEqual(versions,['plain','twill','dense']);
  assert.notDeepEqual(overview(makeRoll({version:'twill'})),info);
  assert.throws(()=>makeRoll({version:'missing'}),/图版/);
  assert.throws(()=>makeRoll({count:1}),/数量/);
  assert.throws(()=>makeRoll({count:37}),/数量/);
  assert.throws(()=>makeRoll({count:4.5}),/数量/);
});

test('fabric layout packs tiles into a deterministic non-overlapping grid without witnesses',()=>{
  const layout = fabricLayout(index);
  assert.deepEqual(fabricLayout(index),layout);
  assert.ok(!JSON.stringify(layout).includes('witness'));
  assert.equal(layout.tiles.length,index.tiles.length);
  assert.ok(layout.tiles.every(tile=>Number.isInteger(tile.x)&&Number.isInteger(tile.y)&&tile.x>=0&&tile.y>=0));
  const info = overview(index);
  assert.deepEqual(info.fabric,layout.fabric);
  assert.deepEqual(info.overview,layout.overview);
  assert.equal(info.overview.scale,4);
  assert.equal(info.overview.width,Math.ceil(layout.fabric.width/4));
  assert.equal(info.overview.height,Math.ceil(layout.fabric.height/4));
  assert.deepEqual(info.tiles,layout.tiles);
  for (let i=0;i<layout.tiles.length;i++) {
    for (let j=i+1;j<layout.tiles.length;j++) {
      const a=layout.tiles[i],b=layout.tiles[j];
      assert.ok(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y,
        '图块不得重叠 '+a.id+' '+b.id);
    }
  }
  assert.ok(layout.fabric.width>=Math.max(...layout.tiles.map(tile=>tile.x+tile.width)));
  assert.ok(layout.fabric.height>=Math.max(...layout.tiles.map(tile=>tile.y+tile.height)));
  assert.equal(fabricLayout(makeRoll({count:16})).columns,4);
});

test('overview rendering downsamples raw fabric blocks and keeps defects visible',()=>{
  const layout = fabricLayout(index);
  const frame = renderOverview(index);
  assert.equal(frame.length,layout.overview.width*layout.overview.height);
  assert.deepEqual(renderOverview(index),frame);
  const roughLayout = layout.tiles.find(tile=>tile.id===rough.id);
  const raw = renderTile(index,rough.id);
  let sum = 0;
  for (let dy=0;dy<4;dy++) for (let dx=0;dx<4;dx++) sum += raw[dy*rough.width+dx];
  const ox = roughLayout.x/4;
  const oy = roughLayout.y/4;
  assert.equal(frame[oy*layout.overview.width+ox],Math.round(sum/16));
  const stained = index.tiles[2];
  const stainLayout = layout.tiles.find(tile=>tile.id===stained.id);
  const witness = stained.witnesses[0];
  const defect = frame[Math.floor((stainLayout.y+witness.y)/4)*layout.overview.width+Math.floor((stainLayout.x+witness.x)/4)];
  const cleanLayout = layout.tiles[0];
  const clean = frame[Math.floor((cleanLayout.y+20)/4)*layout.overview.width+Math.floor((cleanLayout.x+20)/4)];
  assert.ok(defect<clean-30,'全览应保留瑕疵明暗差异');
});

test('window geometry maps fabric points to raw tile coordinates across seams',()=>{
  const layout = fabricLayout(index);
  const corner = {u:layout.tiles[0].width,v:layout.tiles[0].height};
  const rect = clampWindow(layout,corner.u,corner.v);
  assert.deepEqual(tilesInWindow(layout,rect).map(tile=>tile.id),
    ['swatch-01','swatch-02','swatch-04','swatch-05']);
  assert.deepEqual(clampWindow(layout,0,0),{x:0,y:0,width:480,height:270});
  const far = clampWindow(layout,layout.fabric.width,layout.fabric.height);
  assert.equal(far.x+far.width,layout.fabric.width);
  assert.equal(far.y+far.height,layout.fabric.height);
  assert.deepEqual(fabricPoint(layout,corner.u,corner.v),{tile:'swatch-05',x:0,y:0});
  assert.deepEqual(fabricPoint(layout,corner.u-1,corner.v-1),
    {tile:'swatch-01',x:corner.u-1,y:corner.v-1});
  assert.equal(fabricPoint(layout,layout.fabric.width-1,layout.fabric.height+5),null);
  const shortRow = layout.tiles.at(-1);
  assert.equal(fabricPoint(layout,shortRow.x+shortRow.width+2,shortRow.y+2),null);
  const hit = fabricPoint(layout,corner.u+12,corner.v+12);
  assert.deepEqual(markFabric(layout,{tile:hit.tile,kind:'stain',x:hit.x,y:hit.y}),
    {u:corner.u+12,v:corner.v+12});
  assert.throws(()=>markFabric(layout,{tile:'absent',kind:'break',x:1,y:1}),/布面/);
});

test('generated image bytes have declared lengths, reproducible weaving and actual defect pixels',()=>{
  const clean = renderTile(index,index.tiles[0].id);
  const stained = renderTile(index,index.tiles[2].id);
  const broken = renderTile(index,rough.id);
  const knot = index.tiles[3];
  const knotted = renderTile(index,knot.id);
  assert.equal(clean.length,index.tiles[0].width*index.tiles[0].height);
  assert.equal(broken.length,rough.width*rough.height);
  assert.deepEqual(renderTile(index,rough.id),broken);
  assert.equal(broken[rough.width*mark.y+mark.x],32);
  assert.equal(knotted[knot.witnesses[0].y*knot.width+knot.witnesses[0].x],236);
  assert.ok(stained.some(value=>value<78));
  assert.ok(clean.every(value=>value>80&&value<140));
  assert.throws(()=>renderTile(index,'missing'),/图块/);
});

test('mark coordinates are raw, bounded, typed and deduplicated by identity',()=>{
  const value = canonicalMarks(index,[{...mark,displayX:2,untrusted:'value'}]);
  assert.deepEqual(value,[mark]);
  assert.notEqual(value[0],mark);
  assert.deepEqual(canonicalMarks(index,[]),[]);
  assert.throws(()=>canonicalMarks(index,[mark,{...mark}]),/重复/);
  assert.throws(()=>canonicalMarks(index,[{...mark,x:rough.width}]),/范围/);
  assert.throws(()=>canonicalMarks(index,[{...mark,y:-1}]),/范围/);
  assert.throws(()=>canonicalMarks(index,[{...mark,x:1.5}]),/范围/);
  assert.throws(()=>canonicalMarks(index,[{...mark,kind:'other'}]),/分类/);
  assert.throws(()=>canonicalMarks(index,[{...mark,tile:'absent'}]),/范围/);
  assert.throws(()=>canonicalMarks(index,[null]),/无效/);
  assert.throws(()=>canonicalMarks(index,null),/数量/);
  assert.throws(()=>canonicalMarks(index,Array(121).fill(mark)),/数量/);
});

test('evidence is matched once by class and coordinate, extras do not consume witnesses',()=>{
  const result = summarizeEvidence(index,[
    {...mark,kind:'stain'},
    {...mark,x:mark.x+1},
    {...mark,x:mark.x+2},
    {tile:index.tiles[0].id,kind:'break',x:1,y:1},
  ]);
  const count = index.tiles.flatMap(item=>item.witnesses).length;
  assert.deepEqual(result,{marked:4,matched:1,extra:3,missed:count-1});
  assert.deepEqual(summarizeEvidence(index,[]),{marked:0,matched:0,extra:0,missed:count});
  assert.equal(summarizeEvidence(index,[{...mark,x:mark.x+80}]).matched,0);
});

test('analysis reports exact histogram and extreme pixels without deciding labels',()=>{
  const pixels = Uint8Array.from([0,0,15,16,30,32,220,255]);
  const outcome = analyzePixels(pixels,4,2,45);
  assert.equal(outcome.mean,71);
  assert.equal(outcome.histogram.length,16);
  assert.equal(outcome.histogram.reduce((sum,value)=>sum+value,0),8);
  assert.equal(outcome.histogram[0],3);
  assert.equal(outcome.histogram[1],2);
  assert.equal(outcome.histogram[2],1);
  assert.equal(outcome.histogram[13],1);
  assert.equal(outcome.histogram[15],1);
  assert.equal(outcome.flagged,6);
  assert.equal(outcome.rows[0].start,0);
  assert.equal(outcome.rows[0].end,2);
  assert.equal(outcome.rows[0].extreme,6);
  assert.equal(analyzePixels(Uint8Array.of(100),1,1,1).flagged,0);
  assert.throws(()=>analyzePixels(pixels,3,3,45),/无法分析/);
  assert.throws(()=>analyzePixels(pixels,4,2,111),/阈值/);
});

test('real fabric analysis distinguishes clean and visible flawed swatches',()=>{
  const clean = index.tiles[0];
  const quiet = analyzePixels(renderTile(index,clean.id),clean.width,clean.height,45);
  const broken = analyzePixels(renderTile(index,rough.id),rough.width,rough.height,45);
  assert.equal(quiet.flagged,0);
  assert.ok(broken.flagged>300);
  assert.ok(broken.rows.length>2);
  assert.ok(broken.rows.some(item=>item.extreme>0));
  assert.ok(broken.rows.some(item=>item.extreme===0));
  assert.equal(broken.rows.reduce((sum,item)=>sum+item.extreme,0),broken.flagged);
  assert.equal(broken.rows.at(-1).end,rough.height);
});

test('concurrent resubmission is idempotent and different contents conflict',async()=>{
  const store = await openRecords(null,index);
  const [first,second] = await Promise.all([store.submit(request()),store.submit(request())]);
  assert.deepEqual(first,second);
  assert.equal(first.accuracy.matched,1);
  assert.deepEqual(receipt(first),{id:'groupA.request-1',roll:index.id,revision:1,state:'submitted',marked:1});
  await assert.rejects(store.submit(request('request-1',[])),/请求编号/);
  assert.throws(()=>store.submit({...request(),roll:'different'}),/版本/);
  assert.throws(()=>store.submit({...request(),student:''}),/学生编号/);
  assert.throws(()=>store.submit({...request(),request:'x/y'}),/请求编号/);
  const copy = store.get(first.id);
  copy.marks[0].x=0;
  assert.equal(store.get(first.id).marks[0].x,mark.x);
  assert.equal(store.list().length,1);
  assert.equal(store.list('accepted').length,0);
  assert.equal(store.list('submitted')[0].marked,1);
  assert.ok(!Object.hasOwn(store.list()[0],'marks'));
  assert.throws(()=>store.list('wrong'),/复核状态/);
  assert.throws(()=>store.get('missing'),/找不到/);
});

test('concurrent incompatible decisions yield one terminal state and keep original evidence',async()=>{
  const store = await openRecords(null,index);
  const item = await store.submit(request());
  const results = await Promise.allSettled([
    store.review(item.id,{revision:1,decision:'needs-work',note:'请检查断纱边缘'}),
    store.review(item.id,{revision:1,decision:'accepted',note:'通过'}),
  ]);
  assert.equal(results[0].status,'fulfilled');
  assert.equal(results[1].status,'rejected');
  assert.equal(results[1].reason.status,409);
  const accepted = store.get(item.id);
  assert.equal(accepted.revision,2);
  assert.equal(accepted.state,'needs-work');
  assert.equal(accepted.decision.note,'请检查断纱边缘');
  assert.deepEqual(accepted.marks,[mark]);
  assert.deepEqual(await store.submit(request()),accepted);
  assert.throws(()=>store.review(item.id,{revision:2,decision:'needs-work',note:'  '}),/复核内容/);
  await assert.rejects(store.review(item.id,{revision:2,decision:'accepted'}),/已复核/);
  await assert.rejects(store.review('missing',{revision:1,decision:'accepted'}),/找不到/);
  assert.equal(store.list('needs-work').length,1);
  assert.equal(store.list('submitted').length,0);
});

test('persistent state reopens, detects inconsistent evidence, and preserves other records',async()=>{
  const directory = await mkdtemp(path.join(os.tmpdir(),'loom-record-'));
  try {
    const first = await openRecords(directory,index);
    const [item,other] = await Promise.all([first.submit(request('one')),first.submit(request('two',[]))]);
    await first.review(item.id,{revision:1,decision:'accepted',note:'合格'});
    const second = await openRecords(directory,index);
    assert.equal(second.list().length,2);
    assert.equal(second.get(item.id).revision,2);
    assert.equal(second.get(item.id).decision.note,'合格');
    assert.deepEqual(await second.submit(request('two',[])),other);
    assert.deepEqual(await readdir(directory),['reviews.json']);
    await assert.rejects(openRecords(directory,makeRoll({version:'dense'})),/版本/);
    const filename = path.join(directory,'reviews.json');
    const data = JSON.parse(await readFile(filename,'utf8'));
    data.records[0].accuracy.matched++;
    await writeFile(filename,JSON.stringify(data));
    await assert.rejects(openRecords(directory,index),/标记不一致/);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
});

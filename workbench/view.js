import {tilesInWindow,markFabric} from './fabric.js';

export function element(tag,text='',attrs={}) {
  const node = document.createElement(tag);
  node.textContent = text;
  for (const [name,value] of Object.entries(attrs)) {
    if (value !== undefined) node.setAttribute(name,String(value));
  }
  return node;
}

export function control(text,id) {
  return element('button',text,{type:'button',id});
}

export function optionList(id,options) {
  const select = element('select','',{id});
  for (const [value,name] of options) {
    select.append(element('option',name,{value}));
  }
  return select;
}

export async function api(path,options={}) {
  const response = await fetch(path,options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? '服务暂不可用');
  return body;
}

export function post(path,value) {
  return api(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
}

function grayFrame(width,height,pixels) {
  if (pixels.length !== width * height) throw new Error('图块不完整');
  const frame = new ImageData(width,height);
  for (let i = 0; i < pixels.length; i++) {
    const offset = i * 4;
    frame.data[offset] = pixels[i];
    frame.data[offset + 1] = pixels[i];
    frame.data[offset + 2] = pixels[i];
    frame.data[offset + 3] = 255;
  }
  return frame;
}

function strokeMarks(context,marks,map,radius,lineWidth) {
  context.lineWidth = lineWidth;
  context.strokeStyle = '#ffce42';
  for (const mark of marks) {
    const at = map(mark);
    if (!at) continue;
    context.beginPath();
    context.arc(at.x,at.y,radius,0,2 * Math.PI);
    context.stroke();
  }
}

export function paint(canvas,shape,pixels,marks=[]) {
  canvas.width = shape.width;
  canvas.height = shape.height;
  const context = canvas.getContext('2d');
  context.putImageData(grayFrame(shape.width,shape.height,pixels),0,0);
  strokeMarks(context,marks,mark => mark,12,2);
}

function cached(store,key,load) {
  if (!store.has(key)) {
    const pending = load();
    store.set(key,pending);
    pending.catch(() => {
      if (store.get(key) === pending) store.delete(key);
    });
  }
  return store.get(key);
}

const tileCache = new Map();
const canvasCache = new Map();
const overviewCache = new Map();

async function fetchTile(roll,shape) {
  const response = await fetch('/tiles/' + encodeURIComponent(roll) + '/' + encodeURIComponent(shape.id));
  if (!response.ok) throw new Error('无法读取图块');
  const pixels = new Uint8Array(await response.arrayBuffer());
  if (pixels.length !== shape.width * shape.height) throw new Error('图块尺寸不一致');
  return pixels;
}

export function tileBytes(roll,shape) {
  return cached(tileCache,roll + '/' + shape.id,() => fetchTile(roll,shape));
}

export function tileCanvas(roll,shape) {
  return cached(canvasCache,roll + '/' + shape.id,async () => {
    const pixels = await tileBytes(roll,shape);
    const canvas = document.createElement('canvas');
    canvas.width = shape.width;
    canvas.height = shape.height;
    canvas.getContext('2d').putImageData(grayFrame(shape.width,shape.height,pixels),0,0);
    return canvas;
  });
}

export function overviewBytes(roll) {
  return cached(overviewCache,roll.id,async () => {
    const response = await fetch('/overview/' + encodeURIComponent(roll.id));
    if (!response.ok) throw new Error('无法读取布面全览');
    const pixels = new Uint8Array(await response.arrayBuffer());
    if (pixels.length !== roll.overview.width * roll.overview.height) {
      throw new Error('全览尺寸不一致');
    }
    return pixels;
  });
}

export function paintOverview(canvas,roll,pixels,marks=[]) {
  canvas.width = roll.overview.width;
  canvas.height = roll.overview.height;
  const context = canvas.getContext('2d');
  context.putImageData(grayFrame(roll.overview.width,roll.overview.height,pixels),0,0);
  strokeMarks(context,marks,mark => {
    const {u,v} = markFabric(roll,mark);
    return {x:u / roll.overview.scale,y:v / roll.overview.scale};
  },3,1);
}

export function paintWindow(canvas,roll,rect,tiles,marks=[]) {
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#c8d2d8';
  context.fillRect(0,0,rect.width,rect.height);
  for (const tile of tilesInWindow(roll,rect)) {
    const image = tiles.get(tile.id);
    if (image) context.drawImage(image,tile.x - rect.x,tile.y - rect.y);
  }
  strokeMarks(context,marks,mark => {
    const {u,v} = markFabric(roll,mark);
    const x = u - rect.x;
    const y = v - rect.y;
    return x >= -12 && x <= rect.width + 12 && y >= -12 && y <= rect.height + 12 ? {x,y} : null;
  },12,2);
}

export function position(canvas,clientX,clientY) {
  const box = canvas.getBoundingClientRect();
  const x = Math.floor((clientX - box.left) / box.width * canvas.width);
  const y = Math.floor((clientY - box.top) / box.height * canvas.height);
  return {
    x:Math.max(0,Math.min(canvas.width - 1,x)),
    y:Math.max(0,Math.min(canvas.height - 1,y)),
  };
}

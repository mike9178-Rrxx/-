/* A workbench sheet uses the same finished pixels as a clean PNG. Part names
   and palette entries are independent until a player explicitly pairs them. */
const PaintReferenceSheet = (() => {
  'use strict';
  const id = name => document.getElementById(name);
  const colorPattern = /^#?[0-9a-f]{6}$/i;
  const hex = value => value && '#' + value.replace(/^#/,'').toUpperCase();
  function automaticCode(row) {
    const paint = PaintLibrary.forColor(row.paintCode, row.hex);
    return paint ? PaintLibrary.label(paint) : '';
  }

  function validate(lists) {
    const validText = s => typeof s === 'string' && s.length <= 128;
    if (!Array.isArray(lists) || lists.length > 128 || lists.some(list =>
      !list || !validText(list.key) || !Array.isArray(list.rows) || list.rows.length > 128 ||
      list.rows.some(r => !r || !['part','name','hex','code'].every(k => validText(r[k])) ||
        ['paintCode','partId'].some(k => r[k] != null && !validText(r[k])) ||
        (r.hex !== '' && !colorPattern.test(r.hex))))) throw Error('工程的配色清单无效');
  }
  function button(text, click) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mini-btn'; b.textContent = text;
    b.addEventListener('click',click); return b;
  }
  function label(parent, text, field) {
    const node = document.createElement('label'); node.append(text,field); parent.append(node);
  }
  function wrap(g, value, width) {
    const lines = []; let line = '';
    for (const ch of value) {
      if (line && g.measureText(line + ch).width > width) { lines.push(line); line = ''; }
      line += ch;
    }
    if (line) lines.push(line);
    return lines;
  }
  function paintSheet(canvas, sides) {
    const width = 1080, margin = 38, gap = 18;
    const column = (width - 2 * margin - (sides.length-1)*gap)/sides.length;
    const height = Math.max(...sides.map(s=>Math.min(column * 1.5,column*s.canvas.height/s.canvas.width)));
    const font = ' "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
    const g = canvas.getContext('2d');
    const blocks = [];
    function text(value,x,y,max,size,bold,ink) {
      g.font = (bold ? '600 ' : '') + size + 'px' + font;
      for (const line of wrap(g,value,max)) {
        blocks.push({line,x,y,font:g.font,ink}); y += Math.ceil(size * 1.38);
      }
      return y;
    }
    const photoY = 82;
    let below = photoY + height + 22;
    for (const [i,s] of sides.entries()) {
      below = Math.max(below,text(s.title,margin+i*(column+gap),photoY+height+12,column,36,true,'#223a43'));
    }
    let y = below + 32;
    for (const s of sides) {
      y = text(sides.length === 1 ? '部位配色' : s.title+' · 部位配色',margin,y,width-2*margin,46,true,'#19303a') + 16;
      for (const r of s.rows) {
        if (![r.part,r.name,r.hex,r.code].some(Boolean)) continue;
        const x = margin + 80, available = width - margin - x;
        blocks.push({swatch:r.hex || null,y});
        y = text(r.part || '未指定部位',x,y,available,44,true,'#233237');
        y = text([r.name,hex(r.hex)].filter(Boolean).join('  ') || '颜色未配对',x,y,available,40,false,'#303c3e');
        const code = r.code || automaticCode(r);
        if (code) y = text(code,x,y,available,40,false,'#374346');
        y += 20;
        blocks.push({rule:y}); y += 20;
      }
    }
    if (y > 16000) throw Error('清单超出单张图片的高度，请减少本次导出的条目。');
    canvas.width = width; canvas.height = Math.ceil(y+margin);
    g.fillStyle = '#faf9f4'; g.fillRect(0,0,width,canvas.height);
    g.textBaseline = 'top';g.fillStyle = '#1b313b';g.font = '600 44px'+font;g.fillText('涂装配色参考',margin,17);
    for (const [i,s] of sides.entries()) {
      const x = margin+i*(column+gap), scale = Math.min(column/s.canvas.width,height/s.canvas.height);
      const w = s.canvas.width*scale,h = s.canvas.height*scale;
      g.drawImage(s.canvas,x+(column-w)/2,photoY+(height-h)/2,w,h);
    }
    for(const block of blocks){
      if ('swatch' in block) {
        g.fillStyle = block.swatch ? hex(block.swatch) : '#faf9f4';
        g.fillRect(margin,block.y+3,58,58);
        g.strokeStyle = '#747a76';g.lineWidth = 2;g.strokeRect(margin,block.y+3,58,58);
      } else if ('rule' in block) {
        g.fillStyle='#d8dcd5';g.fillRect(margin,block.rule,width-2*margin,2);
      } else {
        g.font=block.font;g.fillStyle=block.ink;g.fillText(block.line,block.x,block.y);
      }
    }
  }
  function bind({state,render,write,changed,trialPaint,toast}) {
    const dialog=id('referenceSheetDialog'),dual=id('referenceDouble'),save=id('saveReferencePNG');
    const canvas=id('referenceCanvas'),status=id('referenceStatus');
    let generation=0, cache, lists, choices, selected, ready=false, writing=false, frame=0;
    const activeKeys=()=>selected.slice(0,dual.checked?2:1);
    const lookup=key=>choices.find(s=>s.key===key);
    const storageKey=key=>key==='current' && state.currentVariantId ? 'working/'+state.currentVariantId : key;
    const freshRow=part=>({part,name:'',hex:'',code:''});
    function paintByPart(key) {
      const byPart = new Map();
      function remember(record) {
        if (!Array.isArray(record?.partIds)) return;
        const paint = PaintLibrary.forColor(record.code, record.hex);
        for (const partId of record.partIds) byPart.set(partId, paint);
      }
      if (key === 'current' || key === 'trial')
        for (const entry of state.history) remember(entry.value?.libraryPartPaint);
      if (key === 'trial') remember(trialPaint());
      return byPart;
    }
    function rows(key) {
      if(!lists.has(key)){
        const stored=state.referenceSheets?.find(s=>s.key===storageKey(key));
        const paints=paintByPart(key);
        const parts=new Map(state.photoParts.map(part=>[part.id,part]));
        const source=stored?.rows || state.photoParts.map(p=>({...freshRow(p.name),partId:p.id}));
        lists.set(key,source.map(row=>{
          const part=parts.get(row.partId);
          if(!part || !paints.has(part.id)) return {...row};
          const paint=paints.get(part.id);
          return {...freshRow(part.name),partId:part.id,...(paint ? {name:paint.name,hex:paint.hex,paintCode:paint.code} : {})};
        }));
      }
      return lists.get(key);
    }
    function redraw() {
      ready=false;save.disabled=true;canvas.hidden=true;
      if(!dialog.open) return;
      const keys=activeKeys();
      if(keys.includes('')){status.textContent='请选择已应用画面或当前试色。';return;}
      if(new Set(keys).size!==keys.length){status.textContent='请选择两个不同的画面。';return;}
      if(keys.some(k=>rows(k).some(r=>r.hex && !colorPattern.test(r.hex)))){status.textContent='色值请填六位十六进制，或留空。';return;}
      if(keys.some(k=>!cache.get(k)?.canvas)){status.textContent='正在生成整机画面…';return;}
      try{
        paintSheet(canvas,keys.map(k=>({canvas:cache.get(k).canvas,title:lookup(k).title,rows:rows(k)})));
        canvas.hidden=false;ready=true;save.disabled=writing;status.textContent='';
      }catch(e){status.textContent=e.message;}
    }
    function queueRedraw(){
      ready=false;save.disabled=true;
      if(!frame)frame=requestAnimationFrame(()=>{frame=0;redraw();});
    }
    function rowEditor(host,key,row){
      const box=document.createElement('div');box.className='reference-entry';host.append(box);
      const fields={};
      function input(key,title,max=128){
        const n=document.createElement('input');n.maxLength=max;n.value=row[key];n.dataset.field=key;
        label(box,title,n);fields[key]=n;
        n.addEventListener('input',()=>{
          row[key]=n.value.trim();
          delete row.partId;
          if(key==='hex') delete row.paintCode;
          updateCodeHint();
          queueRedraw();
        });
      }
      input('part','部位');fields.part.setAttribute('list','referencePartNames');
      const palette=document.createElement('select');
      palette.add(new Option('选择工程色',''));
      state.projectSwatches.forEach((s,i)=>palette.add(new Option(s.name+' '+s.hex,String(i))));
      const match=state.projectSwatches.findIndex(s=>s.name===row.name && hex(s.hex)===hex(row.hex));
      if(match>=0)palette.value=String(match);
      label(box,'工程色',palette);
      palette.addEventListener('change',()=>{
        const swatch=palette.value!=='' && state.projectSwatches[Number(palette.value)];
        if(swatch) setRowColor(swatch.name,swatch.hex,swatch.paintCode);
      });
      function updateCodeHint(){fields.code.placeholder=automaticCode(row);}
      function setRowColor(name,hexValue,code){
        delete row.partId;
        const paint=PaintLibrary.forColor(code,hexValue);
        row.paintCode=paint?.code || '';
        fields.name.value=row.name=name;
        fields.hex.value=row.hex=hexValue;
        updateCodeHint();
        queueRedraw();
      }
      input('name','颜色名');input('hex','色值',7);input('code','品牌／漆号');
      updateCodeHint();
      const activePaint=PaintLibrary.forColor(state.paintLibraryCode,state.color);
      if(activePaint)box.append(button('用当前库漆',()=>setRowColor(activePaint.name,activePaint.hex,activePaint.code)));
      box.append(button('移除',()=>{const list=rows(key);list.splice(list.indexOf(row),1);buildRows();redraw();}));
    }
    function buildRows() {
      const host=id('referenceRows');host.replaceChildren();
      const parts=document.createElement('datalist');parts.id='referencePartNames';
      state.photoParts.forEach(p=>parts.append(new Option(p.name,p.name)));host.append(parts);
      for(const key of new Set(activeKeys().filter(Boolean))){
        const section=document.createElement('section'),heading=document.createElement('h3');
        heading.textContent=lookup(key).title;section.append(heading);host.append(section);
        for(const row of rows(key))rowEditor(section,key,row);
        section.append(button('添加部位',()=>{
          if(rows(key).length>=128){status.textContent='单份清单最多 128 项。';return;}
          rows(key).push(freshRow(''));buildRows();redraw();
        }));
      }
    }
    function rebuild() {
      const host=id('referenceSources');host.replaceChildren();
      for(const [i,key] of activeKeys().entries()){
        const selector=document.createElement('select');selector.id='referenceSource'+i;
        selector.add(new Option('请选择画面',''));
        for(const c of choices)selector.add(new Option(c.title,c.key));
        selector.value=key;label(host,dual.checked?(i===0?'左侧画面':'右侧画面'):'参考图画面',selector);
        selector.addEventListener('change',()=>{selected[i]=selector.value;rebuild();});
      }
      buildRows();redraw();
      const seq=generation;
      for(const [key,entry] of cache)if(!activeKeys().includes(key)){entry.controller.abort();cache.delete(key);}
      for(const key of activeKeys().filter(Boolean)){
        if(cache.has(key))continue;
        const c=lookup(key),entry={controller:new AbortController()};cache.set(key,entry);
        render({...c.options,signal:entry.controller.signal}).then(img=>{
          if(seq!==generation || cache.get(key)!==entry)return;
          entry.canvas=img;redraw();
        }).catch(e=>{
          if(seq!==generation || cache.get(key)!==entry)return;
          cache.delete(key);if(activeKeys().includes(key))status.textContent='画面生成失败：'+e.message;
        });
      }
    }
    const trigger=id('exportReferenceBtn');
    trigger.addEventListener('click',()=>{
      if(!state.img)return;
      if(state.processing||state.restoreInProgress||state.drag){toast('请先完成当前编辑再生成配色图');return;}
      const current=state.variants.find(v=>v.id===state.currentVariantId);
      const trial=state.recolor.previewOn && state.recolor.count>0;
      choices=[{key:'current',title:current?'当前已应用 · '+current.name:'当前已应用',options:{}}];
      if(trial)choices.push({key:'trial',title:'当前试色（尚未应用）',options:{includePreview:true}});
      for(const v of state.variants)choices.push({key:'variant/'+v.id,title:v.name,options:{variantId:v.id}});
      cache=new Map();lists=new Map();generation++;selected=[trial?'':'current',''];
      dual.checked=false;dual.disabled=choices.length<2;dialog.showModal();rebuild();
    });
    dual.addEventListener('change',()=>{
      if(dual.checked&&!selected[1])selected[1]=choices.find(c=>c.key!==selected[0]&&c.options.variantId)?.key||'';
      rebuild();
    });
    id('referenceClose').addEventListener('click',()=>dialog.close());
    dialog.addEventListener('close',()=>{
      generation++;
      for(const entry of cache.values())entry.controller.abort();
      cache.clear();lists.clear();canvas.width=canvas.height=1;
    });
    save.addEventListener('click',async()=>{
      if(!ready||writing)return;
      const seq=generation,keys=activeKeys();
      const changes=keys.map(key=>({key:storageKey(key),rows:rows(key).map(r=>({...r,hex:hex(r.hex)}))}));
      const name=(state.name||'涂装').replace(/\.[^.]*$/,'')+'-配色参考.png';
      writing=true;save.disabled=true;
      try{
        const file=await write(canvas,name);
        if(!file||generation!==seq)return;
        const saved=state.referenceSheets||[];
        const updated=changes.filter(c=>c.key!=='trial' && JSON.stringify(c.rows)!==JSON.stringify(saved.find(s=>s.key===c.key)?.rows||[]));
        if(updated.length){
          const validKeys=new Set(['current',...state.variants.flatMap(v=>['variant/'+v.id,'working/'+v.id])]);
          state.referenceSheets=[...saved.filter(s=>validKeys.has(s.key)&&!updated.some(c=>c.key===s.key)),...updated];changed();
        }
        dialog.close();toast('已导出 '+file);
      }catch(e){status.textContent=e.message;}finally{writing=false;save.disabled=!ready;}
    });
  }
  return {bind,validate};
})();

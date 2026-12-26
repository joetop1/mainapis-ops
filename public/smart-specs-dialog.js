import {propose,columns,organize,bareDiameter} from './smart-specs.js';

export function setupSmartSpecs({$,api,esc,toast,read,busy,apply}){
 const dialog=document.createElement('dialog');
 dialog.id='specPreview';
 dialog.setAttribute('aria-labelledby','specPreviewTitle');
 dialog.innerHTML='<div class="dialog-head"><h2 id="specPreviewTitle">智能整理规格</h2><button type="button" class="close" aria-label="关闭">×</button></div>'+
  '<div class="spec-body"><p class="hint" id="specAdvice"></p><div id="specOptions"></div>'+
  '<div class="table-scroll"><table><thead></thead><tbody></tbody></table></div>'+
  '<p role="status" id="specNotice"></p><div class="spec-actions"><button type="button" class="secondary" id="specAI">AI 辅助识别</button>'+
  '<span class="hint">仅发送原规格文字，可能产生模型费用。识别成功会替换当前预览。</span></div></div>'+
  '<footer><button type="button" class="text" id="specCancel">取消</button><button type="button" class="primary" id="specAccept">应用到编辑页</button></footer>';
 document.body.append(dialog);
 let source,cols,revision=0,loading=false;
 const notice=$('#specNotice'),accept=$('#specAccept'),ai=$('#specAI');
 const shared=c=>new Set(c.values.map(v=>v.trim())).size===1;
 function validate(){
  accept.disabled=true;
  try{
   const incomplete=source.rows.findIndex((_,j)=>cols.some(c=>!c.values[j].trim()));
   if(incomplete>=0)throw Error('第 '+(incomplete+1)+' 行规格未填完整，请对照原文补齐');
   const result=organize(source.rows,cols,source.attrs);
   const count=cols.filter(c=>c.extract).length;
   notice.textContent='保留 '+source.rows.length+' 个 SKU · '+result.spec_names.join(' × ')+(count?' · 共有参数 '+count+' 项':'')+'。请核对后应用，保存商品后生效。';
   notice.classList.remove('campaign-loss');
   accept.disabled=loading;
   return result;
  }catch(e){notice.textContent=e.message;notice.classList.add('campaign-loss');}
 }
 function options(){
  $('#specOptions').innerHTML=cols.map((c,i)=>{
   const unique=new Set(c.values.map(v=>v.trim()));
   return '<div><strong>'+esc(c.name)+'</strong> · '+unique.size+' 项　'+esc([...unique].slice(0,8).join('、'))+(unique.size>8?'…':'')+
    (c.name==='直径'&&c.values.some(bareDiameter)&&c.values.every(v=>!v||bareDiameter(v)||/^φ[0-9.]+mm$/.test(v))?
     '<button type="button" class="text" data-mm="'+i+'">确认将未标单位的 '+c.values.filter(bareDiameter).length+' 行按毫米补齐</button>':'')+
    (shared(c)?'<label><input type="checkbox" data-common="'+i+'" '+(c.extract?'checked':'')+'>移至商品参数</label>':'')+'</div>';
  }).join('');
 }
 function draw(){
  options();
  dialog.querySelector('thead').innerHTML='<tr><th>原规格 / SKU</th>'+cols.map((c,i)=>
   '<th><div class="spec-actions"><button type="button" class="text" data-move="-1" data-col="'+i+'" aria-label="向左移动第'+(i+1)+'列" '+(!i?'disabled':'')+'>←</button>'+
   '<input aria-label="第'+(i+1)+'列名称" data-col="'+i+'" value="'+esc(c.name)+'">'+
   '<button type="button" class="text" data-move="1" data-col="'+i+'" aria-label="向右移动第'+(i+1)+'列" '+(i===cols.length-1?'disabled':'')+'>→</button></div></th>').join('')+'</tr>';
  dialog.querySelector('tbody').innerHTML=source.rows.map((s,j)=>'<tr><td>'+esc(s.spec)+'<small>'+esc(s.sku)+'</small></td>'+
   cols.map((c,i)=>'<td><input data-col="'+i+'" data-row="'+j+'" aria-label="'+esc(s.sku+' 第'+(i+1)+'列')+'" value="'+esc(c.values[j])+'"></td>').join('')+'</tr>').join('');
  validate();
 }
 dialog.oninput=e=>{
  const {col,row,common}=e.target.dataset;
  if(common!==undefined)cols[common].extract=e.target.checked;
  else if(col!==undefined){
   const c=cols[col];
   if(row===undefined)c.name=e.target.value;
   else{c.values[row]=e.target.value;if(!shared(c))c.extract=false;}
   options();
  }
  validate();
 };
 dialog.onclick=e=>{
  const {col,move,mm}=e.target.dataset;
  if(mm!==undefined){
   const c=cols[mm];
   c.values=c.values.map(v=>bareDiameter(v)?v+'mm':v);
   draw();return;
  }
  if(move){const i=Number(col),j=i+Number(move);[cols[i],cols[j]]=[cols[j],cols[i]];draw();}
 };
 dialog.querySelector('.close').onclick=$('#specCancel').onclick=()=>dialog.close();
 dialog.onclose=()=>{revision++;};
 $('#smartSpecs').onclick=()=>{
  try{
   if(busy())throw Error('请等待图片上传或商品保存完成');
   source=read();
   const plan=propose(source.rows,source.names);
   cols=columns(plan);revision++;loading=false;ai.disabled=false;
   $('#specAdvice').textContent=plan.advice||(plan.uncertain?'部分列无法确定，请核对或使用 AI 辅助识别。可修改列名和各行内容。':'已按原规格拆分。可修改列名、用箭头调序，或把相同值移至商品参数。');
   draw();dialog.showModal();
  }catch(e){toast(e.message);}
 };
 ai.onclick=async()=>{
  const current=++revision;
  loading=true;ai.disabled=accept.disabled=true;
  notice.textContent='正在识别原规格…';
  dialog.querySelectorAll('input,[data-move],[data-mm]').forEach(el=>el.disabled=true);
  let error;
  try{
   const plan=await api('/api/products/split-specs','POST',{specs:source.rows.map(r=>r.spec)});
   if(current!==revision||!dialog.open)return;
   cols=columns(plan);
   $('#specAdvice').textContent='AI 拆分建议，请逐行对照原文核对。';
  }catch(e){error=e.message;}
  finally{
   if(current===revision&&dialog.open){
    loading=false;ai.disabled=false;draw();
    if(error)notice.textContent=error+'。可继续手动调整。';
   }
  }
 };
 accept.onclick=()=>{
  const result=validate();if(!result||loading)return;
  if(busy()||JSON.stringify(source)!==JSON.stringify(read())){notice.textContent='编辑内容有变化，请关闭后重新整理。';return;}
  apply(result);dialog.close();toast('规格已应用，请核对并保存商品。');
 };
}

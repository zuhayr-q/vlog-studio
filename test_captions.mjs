import assert from 'node:assert/strict'
import {group,STYLES,drawCaptions,cuesFor,captionKey} from './caption_styles.js'

const nullStop=()=>{}
function frame(cues,t,style='clean',W=1920,H=1080,avoid=[],params={}){
  const ops=[],stack=[]
  let m=[0,0,1,1]
  const ctx={
    drawImage(canvas,...args){ops.push(['image',canvas.width,canvas.height,...args])},
    save(){stack.push([m.slice(),this.globalAlpha])},
    restore(){[m,this.globalAlpha]=stack.pop()},
    translate(x,y){m[0]+=x*m[2];m[1]+=y*m[3]},
    scale(x,y){m[2]*=x;m[3]*=y},
    measureText(text){return {width:[...text].length*parseFloat(this.font.split(' ')[1])*.6}},
    createLinearGradient(){return {addColorStop:nullStop}},
    createRadialGradient(){return {addColorStop:nullStop}},
    fillText(text,x=0,y=0){
      const f=parseFloat(this.font.split(' ')[1])
      ops.push({text,m:[m[0]+x*m[2],m[1]+y*m[3],m[2],m[3]],width:this.measureText(text).width*m[2],height:f*m[3],
        alpha:this.globalAlpha,color:this.fillStyle,direction:this.direction})
    }
  }
  for(const k of ['rotate','bezierCurveTo','stroke','fillRect','setTransform','clearRect','beginPath','moveTo','arcTo','closePath','fill','rect','clip','strokeText'])
    ctx[k]=(...args)=>{assert(args.every(x=>typeof x!=='number'||Number.isFinite(x)));ops.push([k,...args])}
  drawCaptions(ctx,W,H,cues,t,style,params,{avoid})
  assert.equal(stack.length,0)
  return ops
}
const fills=ops=>ops.filter(v=>v.text)
const word=(text,start)=>({text,start,end:start+.26})
const words=[word('Vilo',0),word('tavo!',.3),word('Novi',.6),word('Zemi',1.4)]
const cues=group(words)
assert.deepEqual(cues.map(c=>c.words.length),[2,1,1])
assert(cues[1].end-cues[1].start>=.55)
assert.deepEqual(group([]),[])
assert.deepEqual(group([null,{},word('',0),word('ni',NaN)]),[])
assert.equal(fills(frame([],2)).length,0)
assert.equal(fills(frame(cues,4)).length,0)
assert.equal(fills(frame(cues,.21)).length,2)
assert.equal(fills(frame(cues,.31)).length,2)
assert.equal(fills(frame(cues,.1))[0].m[0],fills(frame(cues,.4))[0].m[0])
assert.equal(Object.keys(STYLES).length,8)
const rapid=Array.from({length:39},(_,i)=>word('zim'+i,Math.floor(i/3)*.1)).reverse()
for(const style of Object.keys(STYLES)){
  for(const words of [1,3,7,99]){
    const seq=group(rapid,{style,words})
    assert.equal(seq.flatMap(c=>c.words).length,rapid.length)
    seq.forEach((c,i)=>{
      assert(c.start<c.end && (!i||seq[i-1].end<=c.start))
      assert(c.words.length<=Math.min(words,STYLES[style].params.words.max))
    })
  }
  const seq=group(words,{style})
  for(const [W,H] of [[1280,720],[1920,1080],[3840,2160],[1080,1920]]){
    const render=t=>frame(seq,t,style,W,H,[{x:0,y:.62,w:1,h:.38}])
    const a=render(.43)
    render(1.53)
    assert.deepEqual(render(.43),a)
    assert(fills(a).length)
    for(const {m:[x,y],width,height} of fills(a)){
      assert(y+height/2<=.62*H && y-height/2>.07*H)
      assert(x-width/2>.05*W && x+width/2<.95*W)
    }
    for(const text of ['zi'.repeat(500),'🪐','Mivo’s','77','زیمبو']){
      const op=fills(frame(group([word(text,0)]),.25,style,W,H,[],{size:999}))[0]
      assert(op.width<=W*.9 && op.height<=H*.8)
      if(text==='زیمبو')assert.equal(op.direction,'rtl')
    }
  }
}
const phrase=s=>s.split(' ').map((text,i)=>word(text,i*.3))
const near=(a,b)=>assert(Math.abs(a-b)<.001,`${a} vs ${b}`)
const bounds=row=>[Math.min(...row.map(v=>v.m[0]-v.width/2)),
  Math.max(...row.map(v=>v.m[0]+v.width/2))]
for(const style of ['pop','ink','neon']){
  for(const link of ["it's the",'in','the']){
    const seq=group(phrase('Vilo zimo naro '+link+' Zemi'),{style})
    assert(seq.every(c=>c.words.length>1))
    assert.equal(seq.at(-1).words.at(-2).text,link.split(' ').at(-1))
  }
  const paused=phrase('Vilo zimo naro Zemi')
  paused[3]=word('Zemi',2)
  assert.equal(group(paused,{style})[1].start,2)
  const seq=group(phrase('Vilo narozima Zemi lumino'),{style})
  for(const W of [1080,1920]){
    for(const t of [.04,.33,.72,1.12]){
      const ops=fills(frame(seq,t,style,W,1080))
      assert.equal(ops.length,1+Math.floor(t/.3))
      for(const y of new Set(ops.map(v=>Math.round(v.m[1]/30)))){
        const [l,r]=bounds(ops.filter(v=>Math.round(v.m[1]/30)===y))
        near(l+r,W)
      }
    }
  }
}
for(const style of ['clean','karaoke','highlight','drama']){
  const ops=frame(cues,.1,style)
  const row=fills(ops).filter(v=>v.color!==STYLES.karaoke.params.accent.default).slice(0,2)
  assert(row[0].alpha>row[1].alpha && row[1].alpha>0)
  if(style==='clean') near(row[0].alpha,1)
  const [l,r]=bounds(row)
  near(l+r,1920)
  const arcs=ops.filter(a=>a[0]==='arcTo')
  if(style==='karaoke') near(arcs[0][1]-arcs[2][1],r-l+68*.76)
  else if(style==='highlight'){
    near(arcs[0][1]-arcs[2][1],row[0].width+68*.32)
    near((arcs[0][1]+arcs[2][1])/2,row[0].m[0]-960)
  } else assert.equal(arcs.length,0)
}
for(const [s,sign] of [['Vilo زیمبو زیباو',-1],['زیمبو Vilo Zemi',1]]){
  const row=fills(frame(group(phrase(s)),.2))
  assert(row.slice(1).every((v,i)=>(v.m[0]-row[i].m[0])*sign>0))
}
const sweep=frame(cues,.13,'karaoke').find(a=>a[0]==='rect')
near(sweep[3],68*.6*4*.5)
let layers=0
globalThis.OffscreenCanvas=class {
  getContext(){return {scale(){},fillText(){layers++}}}
}
try {
  const first=frame(cues,.2,'neon')
  assert.equal(layers,3)
  assert(first.some(a=>a[0]==='image'))
  assert.deepEqual(frame(cues,.2,'neon'),first)
  assert.equal(layers,3)
  frame(cues,.2,'ink')
  assert.equal(layers,5)
} finally { delete globalThis.OffscreenCanvas }
// Bare hearts and stars get the color form; letters, digits and marks that are already right are left alone.
for(const [a,b] of [['❤','❤\ufe0f'],['❤\ufe0f','❤\ufe0f'],['🎂','🎂'],['7','7'],['Vilo™','Vilo™']])
  assert.equal(fills(frame(group([word(a,0)]),.25))[0].text,b)
// Cuts: words inside removed parts go, the rest close up. Montage phrases stop at joins.
const said={words:'a b c d e f'.split(' ').map((text,i)=>({text,start:i,end:i+.9}))}
const closed=cuesFor(said,[{start:0,end:2},{start:4,end:6}],{params:{words:1}})
assert.deepEqual(closed.map(c=>[c.words[0].text,c.start]),[['a',0],['b',1],['e',2],['f',3]])
const joined=cuesFor(said,[{start:4,end:5},{start:0,end:1}],{separate:true})
assert.deepEqual(joined.map(c=>[c.words.map(w=>w.text).join(),c.start,c.end]),[['e',0,1],['a',1,2]])
// Frames that share a key really are identical, which is what lets the export skip them.
for(const style of Object.keys(STYLES)){
  const seq=group(phrase('Vilo tavo zimo naro. Zemi lumino'),{style}),seen=new Map()
  for(let f=0;f<90;f++){
    const key=captionKey(seq,f/30,style)
    if(key===null) continue
    const ops=JSON.stringify(frame(seq,f/30,style))
    if(seen.has(key)) assert.equal(ops,seen.get(key),style+' '+key+' '+f)
    else seen.set(key,ops)
  }
  assert(seen.size>2)
}
console.log('Passed grouping, timing, centering, box fit, direction, avoidance and repeatability across 8 styles and 4 sizes.')

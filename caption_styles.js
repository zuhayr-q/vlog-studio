const themes = {
  clean: ['Clean', '500', '"Helvetica Neue", Arial', 54, '#fafafa', null, 6],
  pop: ['Bold pop', '900', '"Arial Black", Avenir', 104, '#ffffff', '#ffbd52', 4],
  highlight: ['Highlighter', '800', 'Avenir Next, Arial', 68, '#ffffff', '#bcff63', 5],
  karaoke: ['Karaoke fill', '700', '"Helvetica Neue", Arial', 68, '#ffffff', '#54f8eb', 6],
  big: ['One big word', '900', '"Arial Black", Avenir', 226, '#ffffff', '#ff6354', 1],
  ink: ['Handwritten', 'normal', '"Bradley Hand", "Chalkboard SE", "Marker Felt", cursive', 84, '#fff9e7', '#ffc56c', 4],
  drama: ['Drama', 'normal', 'Baskerville, Georgia, serif', 72, '#ffdf98', '#e9b967', 5],
  neon: ['Neon night', '700', 'Avenir, Arial', 84, '#fffaff', '#ff49cf', 4]
}
const field = (label,type,value,min=null,max=null,options=null) =>
  ({label,type,default:value,min,max,options})
export const STYLES = Object.fromEntries(Object.entries(themes).map(
  ([id,[label,,,size,color,accent,count]]) => [id,{label,params:{
    color: field('Color','color',color),
    ...(accent ? {accent:field('Accent','color',accent)} : {}),
    size: field('Size','range',size,32,260),
    position: field('Position','select','bottom',null,null,['top','center','bottom']),
    uppercase: field('Uppercase','boolean',['big','pop','neon'].includes(id)),
    words: field('Words at a time','range',count,1,id==='big'?1:7)
  }}]))
const clamp = (x,a=0,b=1) => Math.min(b,Math.max(a,x))
const ease = x => 1-(1-clamp(x))**3
// Bare symbols such as a heart or star otherwise come out as plain white text shapes.
const colorEmoji = text => text.replace(/(?![\d#*©®™‼⁉ℹ↔-↪Ⓜ〰〽㊗㊙])(\p{Extended_Pictographic})(?![\ufe0e\ufe0f\u{1f3fb}-\u{1f3ff}])/gu,(m,c)=>/\p{Emoji_Presentation}/u.test(c)?c:c+'\ufe0f')
const defaults = id => Object.fromEntries(Object.entries(STYLES[id].params).map(([k,v])=>[k,v.default]))
const known = id => Object.hasOwn(themes,id) ? id : 'clean'

export function group(words=[],options={}) {
  const id=known(options.style)
  const limit=clamp(Math.round(options.words ?? options.params?.words ?? options.maxWords) ||
    defaults(id).words,1,id==='big'?1:7)
  const input=(Array.isArray(words)?words:[]).filter(w=>w && Number.isFinite(w.start) &&
    Number.isFinite(w.end) && typeof w.text==='string' && w.text.trim())
    .map(w=>({text:w.text.trim(),start:Math.max(0,w.start),end:Math.max(0,w.start+.04,w.end)}))
    .sort((a,b)=>a.start-b.start)
  const cues=[]
  // Optimize boundaries backwards so the last few words affect earlier cuts.
  const sense=['pop','ink','neon'].includes(id)
  const linked=/^(?:a|an|the|of|to|for|in|on|at|with|by|from|into|over|under|about|through|as|and|or|but|it's|that's|is|are|we're|my|your|our|this|that)$/i
  const cost=[],next=[]
  cost[input.length]=0
  for(let i=input.length-1;i>=0;i--){
    cost[i]=Infinity
    let length=0
    for(let j=i;j<input.length && j<i+limit;j++){
      const w=input[j],prev=input[j-1]
      length+=w.text.length+(j>i?1:0)
      if(j>i && (length>36 || w.start-prev.end>=.38 ||
          /[.!?,;:…۔،؟]["'”’)]*$/u.test(prev.text))) break
      const dangling=linked.test(w.text.replaceAll('’',"'"))
      const penalty=sense ? (dangling?80:0)+(i===j?12:0) : 0
      const score=cost[j+1]+20+penalty+(limit-(j-i+1))**2/limit
      if(score<=cost[i]) {cost[i]=score;next[i]=j+1}
    }
  }
  for(let i=0;i<input.length;i=next[i]){
    const words=input.slice(i,next[i])
    cues.push({words,start:words[0].start,end:Math.max(...words.map(w=>w.end))})
  }
  // Share available time between phrases with identical timestamps.
  for(let i=0,j;i<cues.length;i=j){
    j=i+1
    while(j<cues.length && cues[j].start===cues[i].start) j++
    const step=Math.min(.56,((cues[j]?.start??Infinity)-cues[i].start)/(j-i))
    for(let k=i+1;k<j;k++) cues[k].start+=step*(k-i)
  }
  return cues.map((c,i)=>{
    const end=Math.min(cues[i+1]?.start??Infinity,Math.max(c.end+.18,c.start+.56))
    return {...c,end}
  }).filter(c=>c.end>c.start)
}

/** Words from the analysis. Lines without word times are spread out by length. */
export function wordsOf(analysis){
  if(analysis?.words?.length) return analysis.words
  return (analysis?.lines||[]).flatMap(l=>{
    const parts=String(l.text).trim().split(/\s+/).filter(Boolean),size=parts.reduce((n,p)=>n+p.length+1,0)
    let at=l.start
    return parts.map(text=>{const start=at;at+=(l.end-l.start)*(text.length+1)/size;return {text,start,end:at}})
  })
}
/** Move words onto the finished timeline. `kept` is [{start,end}] of source time in playing order
 * (what is left after cuts, or a montage's clips). A word belongs to the part its middle is in. */
export function retime(words,kept){
  const list=[...words].filter(w=>w&&Number.isFinite(w.start)&&Number.isFinite(w.end)).sort((a,b)=>a.start-b.start)
  let at=0
  return kept.map(k=>{
    let lo=0,hi=list.length
    while(lo<hi){const m=(lo+hi)>>>1;if(list[m].start<k.start-10) lo=m+1;else hi=m}
    const out=[]
    for(;lo<list.length&&list[lo].start<k.end;lo++){
      const w=list[lo],mid=(w.start+w.end)/2
      if(mid>=k.start&&mid<k.end) out.push({text:w.text,start:at+Math.max(w.start,k.start)-k.start,end:at+Math.min(w.end,k.end)-k.start})
    }
    at+=k.end-k.start
    return out
  })
}
/** The captions for a finished timeline. With `separate` (montages) a phrase never runs across a join. */
export function cuesFor(analysis,kept,{style='clean',params={},separate=false}={}){
  const parts=retime(wordsOf(analysis),kept)
  if(!separate) return group(parts.flat(),{style,params})
  let at=0
  return parts.flatMap((words,i)=>{
    at+=kept[i].end-kept[i].start
    return group(words,{style,params}).map(c=>({...c,end:Math.min(c.end,at)})).filter(c=>c.end>c.start)
  })
}
/** Two moments with the same key draw the same picture. '' means nothing shows; null means it is moving. */
export function captionKey(cues,t,style='clean'){
  let lo=0,hi=cues.length
  while(lo<hi){const m=(lo+hi)>>>1;if(cues[m].start<=t) lo=m+1;else hi=m}
  const c=cues[lo-1]
  if(!c||t>=c.end) return ''
  const id=known(style),span=c.end-c.start,age=t-c.start
  if(c.end-t<Math.min(id==='drama'?.24:.09,span*.18)) return null
  if(age<({drama:.55,ink:.42,clean:.095}[id]??0)) return null
  const move={pop:.22,big:.22,ink:.18,neon:.18,highlight:.15}[id]??0
  let said=0
  for(const w of c.words){
    if(w.start>t) continue
    said++
    if(t-Math.max(c.start,w.start)<move) return null
    if(id==='karaoke'&&t<Math.max(w.end,w.start+.04)) return null
  }
  return lo-1+':'+said
}

// Work in short-edge units. Candidate centers include all obstacle boundaries.
function place(W,H,width,height,position,avoid) {
  const mx=W*.06,my=H*.08
  const target=H*({top:.2,center:.5,bottom:.8}[position]??.8)
  const boxes=(avoid||[]).filter(b=>b && b.w>0 && b.h>0).map(b=>
    [b.x*W-10,b.y*H-10,(b.x+b.w)*W+10,(b.y+b.h)*H+10])
  let best, score=Infinity
  for(let s=Math.min(1,(H-2*my)/height,(W-2*mx)/width);s>.28;s*=.88){
    const a=width*s/2,b=height*s/2
    const xs=[W/2],ys=[clamp(target,my+b,H-my-b)]
    for(const [l,t,r,d] of boxes){
      xs.push(l-a,r+a)
      ys.push(t-b,d+b)
    }
    for(const x of xs) for(const y of ys){
      if(x<mx+a-.001||x>W-mx-a+.001||y<my+b-.001||y>H-my-b+.001) continue
      let area=0
      for(const [l,t,r,d] of boxes)
        area+=Math.max(0,Math.min(x+a,r)-Math.max(x-a,l))*Math.max(0,Math.min(y+b,d)-Math.max(y-b,t))
      const cost=area/(4*a*b)*1e6+Math.hypot(x-W/2,y-target)+(1-s)*900
      if(cost<score){score=cost;best={x,y,s}}
    }
    if(score<1e5 && best && (1-s*.88)*900>score) break
  }
  return best
}
function pill(ctx,x,y,w,h,r,color){
  r=Math.min(r,w/2,h/2)
  ctx.beginPath()
  ctx.moveTo(x+r,y)
  for(const [a,b,c,d] of [[w,0,w,h],[w,h,0,h],[0,h,0,0],[0,0,w,0]])
    ctx.arcTo(x+a,y+b,x+c,y+d,r)
  ctx.closePath()
  ctx.fillStyle=color
  ctx.fill()
}
function layout(ctx,words,p,W){
  const f=p.size,g=f*.32, max=W*.88-f*.92
  const items=words.map(w=>{
    const text=colorEmoji(p.uppercase?w.text.toUpperCase():w.text)
    const rtl=/[\u0590-\u08ff]/u.test(text)
    ctx.direction=rtl?'rtl':'ltr'
    const m=ctx.measureText(text)
    return {...w,text,rtl,w:Math.max(1,m.width)}
  })
  const width=row=>row.reduce((n,v)=>n+v.w+g,-g)
  let rows=[items]
  if(width(items)>max && items.length>1){
    let least=Infinity
    for(let i=1;i<items.length;i++){
      const pair=[items.slice(0,i),items.slice(i)]
      const longest=Math.max(...pair.map(width))
      if(longest<least){least=longest;rows=pair}
    }
  }
  const longest=Math.max(...rows.map(width))
  const fit=Math.min(1,max/longest)
  const vertical=Math.max(.58,fit)
  const letters=items.filter(v=>/\p{L}/u.test(v.text))
  const vote=letters.reduce((n,v)=>n+(v.rtl?-1:1),0)
  const rtl=vote===0?letters[0]?.rtl:vote<0
  rows.forEach((row,i)=>{
    let x=-width(row)/2
    for(const v of row){
      v.x=(rtl?-1:1)*(x+v.w/2)
      v.y=(i-(rows.length-1)/2)*f*1.48
      x+=v.w+g
    }
  })
  return {items,rows,fit,vertical,width:longest*fit+f*.92,height:vertical*f*(1.94+1.48*(rows.length-1))}
}

// Cache only the soft light/shadow. Keep the foreground vector sharp at every scale.
const masks=new Map()
let pixels=0
function shadow(ctx,v,id,f,accent,res){
  const neon=id==='neon'
  const scale=Math.min(2,Math.ceil(res))
  const w=Math.ceil((v.w+1.6*f)*scale),h=Math.ceil(2.6*f*scale)
  if(w>8192 || w*h>4000000 || !ctx.drawImage) return
  const key=JSON.stringify([ctx.font,v.text,v.rtl,id,neon?accent:null,scale,w])
  let canvas=masks.get(key)
  if(!canvas){
    canvas=typeof OffscreenCanvas==='function'?new OffscreenCanvas(w,h):
      globalThis.document?.createElement('canvas')
    if(!canvas) return
    canvas.width=w;canvas.height=h
    const m=canvas.getContext('2d')
    if(!m) return
    m.scale(scale,scale)
    m.font=ctx.font;m.direction=ctx.direction
    m.textAlign='center';m.textBaseline='middle'
    if('letterSpacing' in m) m.letterSpacing=ctx.letterSpacing||'0px'
    const layers=neon?[[.34,0,accent],[.14,0,accent],[.055,0,accent]]:
      [[id==='clean'?.075:.12,.055,'#030512ee'],[.04,.025,'#030512cc']]
    for(const [blur,dy,color] of layers){
      m.shadowColor=color
      m.shadowBlur=f*scale*blur
      m.shadowOffsetY=f*scale*dy
      m.shadowOffsetX=w*2
      m.fillText(v.text,-1.5*w/scale,h/(2*scale))
    }
    while(masks.size>=180 || pixels+w*h>12000000){
      const first=masks.keys().next().value,old=masks.get(first)
      pixels-=old.width*old.height
      masks.delete(first)
    }
    masks.set(key,canvas)
    pixels+=w*h
  }
  ctx.drawImage(canvas,-w/(2*scale),-h/(2*scale),w/scale,h/scale)
}
function falloff(ctx,x,y,w,f,strength=.72){
  ctx.save()
  ctx.translate(x,y)
  ctx.scale(w/2+f*2,f*1.55)
  const g=ctx.createRadialGradient(0,0,0,0,0,1)
  for(let i=0;i<=8;i++) g.addColorStop(i/8,`rgba(7,4,17,${(strength*Math.cos(i/8*Math.PI/2)**1.5).toFixed(3)})`)
  ctx.fillStyle=g
  ctx.fillRect(-1,-1,2,2)
  ctx.restore()
}
export function drawCaptions(ctx,W,H,cues,t,style='clean',params={},options={}){
  if(!(W>0&&H>0&&Number.isFinite(W+H+t))) return
  ctx.save()
  try{
    ctx.setTransform(1,0,0,1,0,0)
    ctx.clearRect(0,0,W,H)
    let lo=0,hi=cues?.length??0
    while(lo<hi){
      const mid=(lo+hi)>>>1
      if(cues[mid].start<=t) lo=mid+1
      else hi=mid
    }
    const c=cues?.[lo-1]
    if(!c?.words.length || t>=c.end) return
    const id=known(style),p={...defaults(id),...params}
    const f=p.size=clamp(+p.size||themes[id][3],32,260)
    const unit=Math.min(W,H)/1080
    W/=unit; H/=unit
    ctx.font=themes[id][1]+' '+f+'px '+themes[id][2]+', sans-serif'
    ctx.textAlign='center'
    ctx.textBaseline='middle'
    ctx.lineJoin='round'
    ctx.shadowBlur=0
    ctx.shadowColor='transparent'
    if('letterSpacing' in ctx) ctx.letterSpacing=id==='drama'?f*.036+'px':'0px'
    const {items,rows,fit,vertical,width,height}=layout(ctx,c.words,p,W)
    const pos=place(W,H,width,height,p.position,c.avoid??options.avoid)
    if(!pos) return
    ctx.scale(unit,unit)
    ctx.translate(pos.x,pos.y)
    ctx.scale(pos.s,pos.s)
    const age=t-c.start, drama=id==='drama'
    const fade=Math.min(1,(c.end-t)/Math.min(drama?.24:.09,(c.end-c.start)*.18))
    const alpha=fade*(drama?ease(age/Math.min(.55,(c.end-c.start)*.7)):
      id==='clean'?.35+.65*ease(age/.095):1)
    ctx.globalAlpha=alpha
    if(drama) ctx.translate(0,f*.14*(1-ease(age/.55)))
    if(id==='ink'){
      const tilt=.022+.012*(items[0].text.length%3)
      ctx.rotate(-Math.min(tilt,f*vertical*.45/width))
    }
    ctx.scale(fit,vertical)
    const current=items.filter(v=>v.start<=t).at(-1)??items[0]
    const build=['pop','big','ink','neon'].includes(id)
    const visible=[]
    for(const row of rows){
      const shown=row.filter(v=>!build||v.start<=t)
      if(!shown.length) continue
      for(const v of shown){
        const dt=t-Math.max(c.start,v.start)
        v.u=ease(dt/.18)
        v.zoom=id==='pop'||id==='big'?1-(1-v.u)*.21+.024*Math.sin(Math.PI*clamp(dt/.22)):1
      }
      const left=Math.min(...shown.map(v=>v.x-v.w*v.zoom/2))
      const right=Math.max(...shown.map(v=>v.x+v.w*v.zoom/2))
      const span=right-left,y=row[0].y
      for(const v of shown) v.x-=(left+right)/2
      visible.push(...shown)
      if(id==='karaoke') pill(ctx,-span/2-f*.38,y-f*.67,span+f*.76,f*1.34,f*.67,'#090b16df')
      if(drama||id==='neon') falloff(ctx,0,y,span,f)
      if(id==='ink') falloff(ctx,0,y,span,f,.5)
      if(id==='ink'){
        const u=ease((age-.04)/.38)
        ctx.save()
        ctx.translate(-span/2,y+f*.51)
        ctx.beginPath()
        ctx.rect(-f*.04,-f*.2,(span+f*.08)*u,f*.4)
        ctx.clip()
        ctx.beginPath()
        ctx.moveTo(0,f*.05)
        ctx.bezierCurveTo(span*.23,-f*.08,span*.72,f*.04,span,0)
        ctx.lineCap='round';ctx.lineWidth=f*.046;ctx.strokeStyle=p.accent
        ctx.stroke()
        ctx.restore()
      }
    }
    if(id==='highlight'){
      const prev=items[items.indexOf(current)-1]??current
      const u=ease((t-current.start)/.15)
      const mix=k=>prev[k]+(current[k]-prev[k])*u
      const w=mix('w')+f*.32
      pill(ctx,mix('x')-w/2,mix('y')-f*.59,w,f*1.18,f*.19,p.accent)
      // Preserve this path to recolor just the covered portions during the slide.
    }
    for(const v of visible){
      ctx.save()
      ctx.direction=v.rtl?'rtl':'ltr'
      ctx.translate(v.x,v.y)
      ctx.globalAlpha=alpha*(v.start>t?.66:build?.55+.45*v.u:1)
      if(id==='pop'||id==='big'){
        ctx.translate(0,f*.1*(1-v.u))
        ctx.scale(v.zoom,v.zoom)
      }
      if(id==='big'){
        const w=v.w*.58*v.u
        pill(ctx,-w/2,f*.51,w,f*.04,f*.02,p.accent)
      }
      if(id!=='karaoke') shadow(ctx,v,id,f,p.accent,unit)
      if(['pop','big','highlight'].includes(id)){
        ctx.strokeStyle='#10101a'
        ctx.lineWidth=f*.082
        ctx.strokeText(v.text,0,0)
      }
      if(id==='ink'){
        ctx.strokeStyle='#17110a'
        ctx.lineWidth=f*.13
        ctx.strokeText(v.text,0,0)
        // the pen is thin, so give it a little more body
        ctx.strokeStyle=p.color
        ctx.lineWidth=f*.022
        ctx.strokeText(v.text,0,0)
      }
      ctx.fillStyle=id==='pop'&&v===current?p.accent:p.color
      if(drama){
        const gold=ctx.createLinearGradient(0,-f*.42,0,f*.4)
        gold.addColorStop(0,'#fff9dc')
        gold.addColorStop(.43,p.color)
        gold.addColorStop(.48,'#fffbe6')
        gold.addColorStop(.55,p.color)
        gold.addColorStop(1,p.accent)
        ctx.fillStyle=gold
      }
      ctx.fillText(v.text,0,0)
      if(id==='karaoke'&&t>v.start){
        const fraction=clamp((t-v.start)/Math.max(.04,v.end-v.start))
        ctx.beginPath()
        ctx.rect(v.rtl?v.w*(.5-fraction):-v.w/2,-f,v.w*fraction,2*f)
        ctx.clip()
        ctx.fillStyle=p.accent
        ctx.fillText(v.text,0,0)
      }
      ctx.restore()
    }
    if(id==='highlight'){
      ctx.fillStyle=p.accent
      ctx.fill()
      ctx.clip()
      ctx.fillStyle='#10101a'
      for(const v of visible){
        ctx.direction=v.rtl?'rtl':'ltr'
        ctx.fillText(v.text,v.x,v.y)
      }
    }
  } finally {ctx.restore()}
}

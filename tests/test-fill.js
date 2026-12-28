const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
// Run: node tests/test-fill.js   (needs Playwright; set CHROMIUM to a Chromium binary)
const fs=require('fs'), path=require('path'); const S=__dirname; const js=fs.readFileSync(path.join(__dirname,'..','fill.js'),'utf8');
const assert=(c,m)=>{ if(!c){console.log('FAIL',m); process.exitCode=1} else console.log('ok',m) };
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROMIUM});
 const ctx=await b.newContext({viewport:{width:500,height:400}}); await ctx.addInitScript(js);
 const p=await ctx.newPage(); await p.goto('file://'+S+'/player.html'); await p.waitForTimeout(300);
 await p.click('#fs');
 let r=await p.evaluate(()=>{const q=document.getElementById('player').getBoundingClientRect();const vis=id=>getComputedStyle(document.getElementById(id)).visibility;
   const v=document.getElementById('v').getBoundingClientRect(), bt=document.getElementById('fs').getBoundingClientRect();
   return {vh:v.height, btnBottom:bt.bottom, w:q.width,h:q.height,x:q.x,y:q.y,fe:document.fullscreenElement&&document.fullscreenElement.id,float:vis('float'),sub:vis('sub'),hdr:getComputedStyle(document.querySelector('header')).visibility}});
 console.log(r);
 assert(r.w===500&&r.h===400&&r.x===0&&r.y===0,'player fills window despite transformed ancestor');
 assert(r.vh>300&&r.btnBottom<=400,'video grows, in-flow control bar stays on screen');
 assert(r.fe==='player','fullscreenElement reports player');
 assert(r.float==='hidden'&&r.hdr==='hidden'&&r.sub==='visible','floats hidden, subtitle visible');
 await p.click('#fs'); r=await p.evaluate(()=>[document.getElementById('player').getBoundingClientRect().width,document.fullscreenElement]);
 assert(r[0]===320&&r[1]===null,'player button exits');
 await p.evaluate(()=>window.__sfwbToggle()); r=await p.evaluate(()=>document.getElementById('player').getBoundingClientRect().width);
 assert(r===500,'browser toggle fills biggest video player');
 await p.keyboard.press('Escape'); r=await p.evaluate(()=>document.getElementById('player').getBoundingClientRect().width);
 assert(r===320,'Escape exits');
 const f=p.frame({url:/inner/}); await f.click('#fs2'); await p.waitForTimeout(200);
 r=await p.evaluate(()=>{const q=document.getElementById('ifr').getBoundingClientRect();return [q.width,q.height,getComputedStyle(document.getElementById('float')).visibility]});
 const r2=await f.evaluate(()=>{const q=document.getElementById('p2').getBoundingClientRect();return [q.width,q.height,getComputedStyle(document.getElementById('sub2')).visibility]});
 console.log(r,r2);
 assert(r[0]===500&&r[1]===400&&r[2]==='hidden','iframe fills window');
 assert(r2[0]===500&&r2[1]===400&&r2[2]==='visible','player inside iframe fills it, subtitle visible');
 await p.keyboard.press('Escape'); await p.waitForTimeout(200);
 r=await p.evaluate(()=>document.getElementById('ifr').getBoundingClientRect().width); const r3=await f.evaluate(()=>document.fullscreenElement);
 console.log(r,r3); assert(r===404&&r3===null,'Escape in parent exits iframe fill and inner state');
 // A frame can't fill the window without a click: a forged message, and a toggle asked of the page from below, do nothing.
 // Playwright's evaluate counts as a click, so the message goes out from a timer once that activation has run out.
 await f.evaluate(()=>{ setTimeout(()=>parent.postMessage({__sfwb:'fill',on:true},'*'), 5500); }); await p.waitForTimeout(6000);
 r=await p.evaluate(()=>document.getElementById('ifr').getBoundingClientRect().width);
 assert(r===404,`fill message from a frame without a click is ignored: ${r}`);
 await f.evaluate(()=>parent.postMessage({__sfwb:'toggle'},'*')); await p.waitForTimeout(200);   // even with a click
 r=await p.evaluate(()=>document.getElementById('player').getBoundingClientRect().width);
 assert(r===320,`toggle message from a frame below is ignored: ${r}`);
 // The toolbar toggle reaches a player inside a frame: the frame fills because the page asked it to.
 await p.goto('file://'+S+'/player-frame.html'); await p.waitForTimeout(300);
 await p.evaluate(()=>window.__sfwbToggle()); await p.waitForTimeout(200);
 r=await p.evaluate(()=>document.getElementById('ifr').getBoundingClientRect().width);
 assert(r===500,`browser toggle fills a player inside a frame: ${r}`);
 await p.keyboard.press('Escape'); await p.waitForTimeout(100);
 // Absolutely placed video: covers the window at every shape, so object-fit centres it without cropping.
 await p.goto('file://'+S+'/player-abs.html'); await p.waitForTimeout(200); await p.click('#fs');
 for (const [w,h] of [[500,400],[900,300],[300,700]]) {
   await p.setViewportSize({width:w,height:h}); await p.waitForTimeout(100);
   r=await p.evaluate(()=>{const q=document.getElementById('v').getBoundingClientRect();return [q.x,q.y,q.width,q.height,getComputedStyle(document.getElementById('v')).objectFit]});
   assert(r[0]===0&&r[1]===0&&r[2]===w&&r[3]===h&&r[4]==='contain',`absolute video covers ${w}x${h} window, object-fit contain: ${r}`);
 }
 // A title under the video in the same column, and no fullscreen button we know: the player fills, the title doesn't come along.
 await p.setViewportSize({width:500,height:400});
 for (const [name,video] of [['a bare video','<video id=v style="width:320px;height:180px;display:block"></video>'],['a video in a player box','<section id=box style="position:relative"><video id=v style="width:320px;height:180px;display:block"></video><p id=sub style="position:absolute;bottom:4px;margin:0">subtitle</p></section>']]) {
   await p.goto('data:text/html,'+encodeURIComponent('<!doctype html><div style="width:320px">'+video+'<h1 id=title style="font-size:20px">Title</h1><p>About it</p></div>'));
   await p.evaluate(()=>window.__sfwbToggle());
   r=await p.evaluate(()=>{const q=document.getElementById('v').getBoundingClientRect(),s=document.getElementById('sub');return [q.x,q.y,q.width,q.height,getComputedStyle(document.getElementById('title')).visibility,s?getComputedStyle(s).visibility:'visible']});
   assert(r[0]===0&&r[1]===0&&r[2]===500&&r[3]===400&&r[4]==='hidden'&&r[5]==='visible',`${name} above a title fills the window, the title is hidden, a subtitle on the video isn't: ${r}`);
   await p.keyboard.press('Escape');
 }
 // Whole-page fullscreen (YouTube): nothing is hidden, the page lays itself out; the toolbar toggle goes through its button.
 await p.setViewportSize({width:500,height:400});
 for (const how of ['button','toggle']) {
   await p.goto('file://'+S+'/player-page.html'); await p.waitForTimeout(200);
   if (how==='button') await p.click('.ytp-fullscreen-button'); else await p.evaluate(()=>window.__sfwbToggle());
   await p.waitForTimeout(100);
   r=await p.evaluate(()=>{const v=document.getElementById('v'),q=v.getBoundingClientRect();return [q.width,q.height,getComputedStyle(v).visibility,document.fullscreenElement===document.documentElement]});
   assert(r[0]===500&&r[1]===400&&r[2]==='visible'&&r[3],`page fullscreen via ${how}: video visible and fills window: ${r}`);
   await p.keyboard.press('Escape'); await p.waitForTimeout(100);
   r=await p.evaluate(()=>[document.getElementById('v').getBoundingClientRect().width,document.fullscreenElement]);
   assert(r[0]===320&&r[1]===null,`page fullscreen via ${how}: Escape restores`);
 }
 await b.close();})();

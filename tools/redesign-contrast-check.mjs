// Redesign 2/7 contrast check: every accent x theme pair and every text/status token against the surfaces it sits
// on, computed from the LIVE tokens in the real renderer (WCAG 2 formula). Fails (exit 1) under 4.5:1.
// Usage: node tools/redesign-contrast-check.mjs <absolute disposable profile root>
import path from 'node:path'; import { createRequire } from 'node:module'; import { _electron as electron } from 'playwright';
const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({executablePath:createRequire(import.meta.url)('electron'),args:[path.resolve('tools/dashboard-fixture-main.cjs'),'--profile-root='+process.argv[2]],env});
const page=await app.firstWindow(); await page.waitForFunction(()=>document.querySelector('#splash').hidden);
const out=await page.evaluate(()=>{
 const parse=c=>{const m=c.match(/[\d.]+/g).map(Number);return m;};
 const lum=([r,g,b])=>{const f=v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4};return .2126*f(r)+.7152*f(g)+.0722*f(b)};
 const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return +((x+.05)/(y+.05)).toFixed(2)};
 const probe=document.createElement('div');document.body.append(probe);
 const col=v=>{probe.style.color=`var(${v})`;return parse(getComputedStyle(probe).color)};
 const rows=[];
 for(const theme of ['dark','light'])for(const accent of ['sprout','teal','ocean','violet','amber','rose']){
  document.documentElement.dataset.theme=theme;document.documentElement.dataset.accent=accent;
  const r={theme,accent,
   primary:ratio(col('--accent-fg'),col('--accent')),
   accentTextCanvas:ratio(col('--accent-text'),col('--c-canvas')),
   accentTextSurface1:ratio(col('--accent-text'),col('--c-surface-1')),
   selectedNav:ratio(col('--c-text'),col('--c-surface-2'))};
  rows.push(r);
 }
 for(const theme of ['dark','light']){document.documentElement.dataset.theme=theme;
  rows.push({theme,text3canvas:ratio(col('--c-text-3'),col('--c-canvas')),text3s1:ratio(col('--c-text-3'),col('--c-surface-1')),text3s2:ratio(col('--c-text-3'),col('--c-surface-2')),text2s1:ratio(col('--c-text-2'),col('--c-surface-1')),running:ratio(col('--c-running'),col('--c-surface-1')),attention:ratio(col('--c-attention'),col('--c-surface-1')),danger:ratio(col('--c-danger-text'),col('--c-surface-1')),info:ratio(col('--c-info'),col('--c-surface-1')),sidebarText3:ratio(col('--c-text-3'),col('--c-sidebar'))});}
 return rows;});
let failed=0;
for(const r of out){const low=Object.entries(r).filter(([k,v])=>typeof v==='number'&&v<4.5);if(low.length)failed++;console.log((low.length?'FAIL ':'ok   ')+JSON.stringify(r));}
await app.close(); console.log(failed?`${failed} rows below 4.5:1`:'all pairs >= 4.5:1'); process.exit(failed?1:0);

// The expanded element in headless Chromium. The image frame: the original
// replaces the preview without moving or resizing the frame, both layers fill
// it, and a smaller window keeps the proportion (SPEC_ELEMENT_MEDIA_GEOMETRY.md).
// The layout (SPEC_FRONTEND.md, «Раскладка открытого элемента»): beside a
// sidebar the content stands centred between it and the panel's column
// (the line before the panel, Р2), the view stacks when both margins reach
// the inset, the stacked panel sections are no
// wider than the reading column and centred, body media stand centred in the
// article's column, a video's box is its frame, a panel taller than the
// window scrolls to its last section, a picture whose record has a wrong
// size takes its own, and the player of a YouTube line of the text is a row
// of the text's media as wide as the column (SPEC_FRONTEND.md, «Медиа
// элемента из текста заметки», М4). One rule for every element
// (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ9): a lone picture and a lone video stand
// at the top of the 680 column and take the caret under them by a click and
// from the keyboard without moving, a file's plate stands centred 20 px from
// the text, a note of the earlier form stands as it will after its
// conversion, an empty element takes the caret by a click; these run on the
// editing page `/__editing` with its made-up backend, on real events. Real
// layout, which the jsdom tests of Detail cannot measure.
// Starts and stops its own Vite.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {COLD_START_MS,startAuditVite} from './audit-vite.mjs';

const entry='/detail-image-geometry-entry.js';
// The sidebar beside the open element in the layout pages, and the window height
// (85 % of it, 680, is the media height limit). The reading column,
// `DETAIL_CONTENT_MAX_WIDTH_PX` (user's decision of 16.10.2026: 680 instead
// of 768). A window too short for the panel's sections. The line before the
// panel, `DETAIL_RAIL_LINE_PX` (user's decisions of 24.10.2026), and the
// panel, `DETAIL_RAIL_WIDTH_PX`.
const SIDEBAR=240,HEIGHT=800,LIMIT=0.85*HEIGHT,COLUMN=680,SHORT=400,RAIL_LINE=1,RAIL=320;
const vite=await startAuditVite([{
    name:'detail-image-geometry-audit',
    resolveId(id){if(id===entry)return `\0${entry}`;},
    load(id){if(id!==`\0${entry}`)return;return `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {Detail} from '/src/components/Detail.tsx';
      import {DndContext} from '@dnd-kit/core';
      import {TooltipProvider} from '/src/components/ui/tooltip.tsx';
      import '/src/styles/global.css';
      const params=new URLSearchParams(location.search);
      const sample=params.get('sample');
      const width=Number(params.get('w')),height=Number(params.get('h'));
      // The player listens to its page's events (the shell's report of a right
      // click in its frame): the page has a name, and no event ever comes.
      window.__TAURI_INTERNALS__={convertFileSrc:path=>sample?location.origin+'/media/'+encodeURIComponent(path.split('/').pop()):location.origin+'/image/'+(path.includes('thumbs')?'preview':'original'),invoke:async(command,args)=>{if(command==='get_element')return null;if(command==='youtube_player_url')return location.origin+'/player/'+new URL(args.sourceUrl).searchParams.get('v');if(command==='report_source_video_pointer')return null;if(command==='source_video_download_status')return null;if(command==='plugin:event|listen')return 0;if(command==='plugin:event|unlisten')return null;throw Error(command);},transformCallback:()=>0,metadata:{currentWindow:{label:'tab-1'},currentWebview:{windowLabel:'tab-1',label:'tab-1'}}};
      // A row of the earlier form carries its \`file\` as a part at its place
      // (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ5): an empty text, offset 0.
      const withPart=row=>({...row,media_file_origin:'property',pending_parts:[{at:0,kind:'file',value:row.media_file}]});
      const base={id:1,slug:'element',element_kind:'media',title:'Element',display_title:'Element',fallback_label:'Element',description:null,url:null,media_file:null,thumbnail:null,saved_at:'2026-09-19T00:00:00Z',source:null,width:null,height:null,author:null,body:'',preview_text:null,first_image:null,media_urls:null,media_dimensions:null,preview_manifest:null,feed_playback:null,thumb_format:null,thumb_mtime:0,related_notes:[],tags:[]};
      const text='A line of the article that is long enough to fill the reading column from its left edge to its right edge. '.repeat(6);
      const samples={
        article:{...base,element_kind:'article',url:'https://example.com/a',body:text+'\\n\\n![[tall.mp4]]\\n\\n'+text+'\\n\\n![[small.png]]\\n\\n'+text,preview_manifest:JSON.stringify({kind:'image',primary_preview_path:'element.jpg',tiles:[{source_path:'Media/tall.mp4',preview_path:'element.preview-1.jpg',width:1080,height:1920,is_video:true,is_video_poster:true},{source_path:'Media/small.png',preview_path:'element.preview-2.jpg',width:600,height:300,is_video:false,is_video_poster:false}]})},
        image:withPart({...base,media_file:'Media/photo.png',width:880,height:1100}),
        video:withPart({...base,media_file:'Media/tall.mp4',width:1080,height:1920}),
        panel:{...base,element_kind:'article',url:'https://example.com/p',author:'Author',body:text,related_notes:Array.from({length:16},(_,index)=>'Note '+(index+1))},
        wrong:withPart({...base,media_file:'Media/wide.png',width:1077,height:1500}),
        youtube:{...base,element_kind:'article',url:'https://example.com/y',body:text+'\\n\\n![](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\\n\\n'+text+'\\n\\n![[small.png]]\\n\\n'+text,video_covers:{dQw4w9WgXcQ:'Media/cover.png'},preview_manifest:JSON.stringify({kind:'image',primary_preview_path:'element.jpg',tiles:[{source_path:'Media/small.png',preview_path:'element.preview-1.jpg',width:600,height:300,is_video:false,is_video_poster:false}]})},
      };
      const element=sample?samples[sample]:withPart({...base,slug:'image',title:'Image',display_title:'Image',fallback_label:'Image',media_file:'image.jpg',width:params.has('legacy')?null:width,height:params.has('legacy')?null:height});
      const noop=()=>{};
      const detail=React.createElement(Detail,{element:element,vaultPath:'/vault',thumbsRootPath:'/thumbs',tags:[],onClose:noop,onToggleTag:noop,onCreateAndAssign:noop,onRequestRename:noop,onRequestDelete:noop});
      const shell=sample?React.createElement('div',{style:{display:'flex',height:'100vh'}},React.createElement('aside',{'data-audit-sidebar':'',style:{width:'${SIDEBAR}px',flex:'none'}}),React.createElement('main',{style:{position:'relative',flex:'1',minWidth:0}},detail)):detail;
      createRoot(document.getElementById('root')).render(React.createElement(TooltipProvider,null,React.createElement(DndContext,null,shell)));`;
    },
    configureServer(server){server.middlewares.use(async(req,res,next)=>{
      if(!req.url.startsWith('/__detail-image-audit'))return next();
      res.setHeader('Content-Type','text/html');
      res.end(await server.transformIndexHtml(req.url,`<html><body><div id="root" style="height:100vh"></div><script type="module" src="${entry}"></script></body></html>`));
    });},
}]);

/** Same within a pixel: Chromium lays out in fractions of one. */
function near(actual,expected,message){assert(Math.abs(actual-expected)<=1,`${message}: ${actual} against ${expected}`);}

/** A medium's frame width in the reading column: its own width, or its width
 *  at the height limit when narrower (Р6, Р7). */
function contentWidth([width,height]){return Math.min(COLUMN,width,LIMIT*width/height);}

/** The narrowest whole window width beside the panel (Р3): the open element
 *  stacks under `4 × pad + W + 321`, the panel's column with its line, and
 *  the sidebar takes the rest of the window. One pixel narrower stacks. */
function lastWidthBesidePanel(pad,content){return Math.ceil(SIDEBAR+4*pad+content+RAIL+RAIL_LINE);}

/** The open element's geometry as the reader sees it. `pad` is
 *  `--element-content-pad` from the page's computed styles, in pixels. */
async function measure(page){
  return page.evaluate(()=>{
    const box=node=>{if(!node)return null;const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
    const all=selector=>[...document.querySelectorAll(selector)].map(box);
    const layout=document.querySelector('[data-detail-layout-mode]');
    // The token as the page resolves it, whatever its unit: a ruler of its width.
    const ruler=document.createElement('div');
    ruler.style.cssText=`position:absolute;visibility:hidden;width:${getComputedStyle(layout).getPropertyValue('--element-content-pad').trim()}`;
    layout.append(ruler);
    const pad=parseFloat(getComputedStyle(ruler).width);
    ruler.remove();
    return {
      mode:layout.getAttribute('data-detail-layout-mode'),
      pad,
      main:box(document.querySelector('main')),
      column:box(document.querySelector('[data-detail-article-column]')),
      scroll:box(document.querySelector('[data-detail-scroll]')),
      panel:box(document.querySelector('[data-metadata-scroll]')),
      panelSections:all('[data-detail-panel-section]'),
      image:box(document.querySelector('[data-detail-image]')),
      bodyMedia:all('[data-article-media-stack] > [data-detail-media-action-frame]'),
      videos:[...document.querySelectorAll('[data-detail-video]')].map(frame=>({frame:box(frame),video:box(frame.querySelector('video'))})),
    };
  });
}

/** Beside the panel: `content` centred between the sidebar and the panel's
 *  column, which starts with its line an inset before the panel (Р2). */
function assertCentredBesidePanel(geometry,content,label){
  assert.equal(geometry.mode,'rail',`${label}: beside the panel`);
  const left=content.left-geometry.main.left,right=geometry.panel.left-geometry.pad-RAIL_LINE-content.right;
  near(left,right,`${label}: equal margins`);
  assert(Math.min(left,right)>=geometry.pad-1,`${label}: margins under the inset`);
  near(geometry.panel.right,geometry.main.right-geometry.pad,`${label}: panel an inset off the right edge`);
  return left;
}

/** Stacked: the content centred; under it the panel sections centred, as wide
 *  as the reading column, or across the width between the insets when that
 *  is narrower (Р4). Whether the reading column held them. */
function assertStacked(geometry,content,label){
  assert.equal(geometry.mode,'stacked',`${label}: stacked`);
  near(content.left-geometry.main.left,geometry.main.right-content.right,`${label}: content centred`);
  assert(geometry.panelSections.length>0,`${label}: panel sections under the content`);
  const between=geometry.main.width-2*geometry.pad,held=between>COLUMN;
  for(const section of geometry.panelSections){
    near(section.width,held?COLUMN:between,`${label}: panel section ${held?'as wide as the reading column':'across the width between the insets'}`);
    near(section.left-geometry.main.left,geometry.main.right-section.right,`${label}: panel section centred`);
  }
  return held;
}

/** A video's element is its frame, in its own proportion, under the limit. */
function assertVideoFillsFrame({frame,video},ratio,label){
  for(const side of ['left','top','width','height'])near(video[side],frame[side],`${label}: video ${side} equals its frame`);
  assert(Math.abs(frame.width/frame.height-ratio)<0.01,`${label}: frame proportion`);
  assert(frame.height<=LIMIT+0.5,`${label}: under the height limit`);
}

let browser;
try{
  browser=await chromium.launch({headless:true});
  for(const [width,height] of [[1600,1200],[1200,1600],[240,160]])for(const legacy of [false,true]){
    const page=await browser.newPage({viewport:{width:1200,height:800}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));    let release;const gate=new Promise(resolve=>release=resolve);
    await page.route('**/image/*',async route=>{
      const original=route.request().url().endsWith('original');
      if(original)await gate;
      const divisor=original?1:5;
      await route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${width/divisor}" height="${height/divisor}"><rect width="100%" height="100%" fill="orange"/></svg>`});
    });
    await page.goto(new URL(`/__detail-image-audit?w=${width}&h=${height}${legacy?'&legacy=1':''}`,vite.origin).href,{waitUntil:'domcontentloaded'});
    const frame=page.locator('[data-detail-image]');
    await page.waitForFunction(()=>document.querySelector('[data-detail-preview-backing]')?.naturalWidth>0,null,{timeout:COLD_START_MS});
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(100);
    const before=await frame.boundingBox();
    assert(before.width>0&&before.height>0);
    release();
    await page.locator('[data-detail-preview-backing]').waitFor({state:'detached'});
    assert.deepEqual(await frame.boundingBox(),before,'original load must not move or resize the frame');
    const original=frame.locator('img');
    assert.deepEqual(await original.boundingBox(),before,'both layers fill the same frame');
    await page.setViewportSize({width:904,height:600});
    await page.waitForTimeout(100);
    const resized=await frame.boundingBox();
    assert(resized.width>0&&resized.height<=510.1);
    assert(Math.abs(resized.width/resized.height-width/height)<0.01);
    assert.deepEqual(errors,[]);
    console.log(`PASS ${width}x${height} ${legacy?'legacy':'metadata'}: stable swap, contain, resize`);
    await page.close();
  }

  // The layout. Each element at the last window width beside the panel and the
  // first stacked one, computed from the page's pad (Р3) and the reading
  // column 680 of every element (ОВ1): with pad 16, 1305 beside the sidebar.
  const images={'photo.png':[880,1100],'small.png':[600,300],'wide.png':[1920,1080]};
  async function openElement(sample,width,height=HEIGHT){
    const page=await browser.newPage({viewport:{width,height}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/media/*',async route=>{
      const name=decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
      // No video file is served: the frame's geometry comes from the record.
      if(name.endsWith('.mp4'))return route.fulfill({status:404,body:''});
      const [w,h]=images[name]??[64,64];
      await route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="orange"/></svg>`});
    });
    await page.goto(new URL(`/__detail-image-audit?sample=${sample}`,vite.origin).href,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('[data-detail-layout-mode]',{timeout:COLD_START_MS});
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(150);
    return {page,errors,async resize(next){await page.setViewportSize({width:next,height:HEIGHT});await page.waitForTimeout(150);return measure(page);}};
  }

  {
    const {page,errors,resize}=await openElement('article',1600);
    const beside=lastWidthBesidePanel((await resize(1600)).pad,COLUMN),stacked=beside-1;
    for(const width of [1600,beside,stacked,900]){
      const geometry=await resize(width);
      const label=`article at ${width}`;
      if(width>=beside){
        const margin=assertCentredBesidePanel(geometry,geometry.column,label);
        if(width===beside)near(margin,geometry.pad,`${label}: margins at the inset on the last width beside the panel`);
      }else{
        // Stacked one pixel under the threshold the area is wider than the
        // column, at 900 (660 for the element) not.
        assert.equal(assertStacked(geometry,geometry.column,label),width===stacked,`${label}: panel sections held by the reading column`);
      }
      assert.equal(geometry.bodyMedia.length,2,`${label}: both body media`);
      for(const media of geometry.bodyMedia)near(media.left-geometry.column.left,geometry.column.right-media.right,`${label}: body media centred in the column`);
      assert.equal(geometry.videos.length,1,`${label}: the body video`);
      assertVideoFillsFrame(geometry.videos[0],1080/1920,`${label} body video`);
      near(geometry.videos[0].frame.height,LIMIT,`${label}: portrait body video at the height limit`);
    }
    assert.deepEqual(errors,[]);
    console.log(`PASS article: centred beside the panel at 1600 and ${beside}, stacked at ${stacked} with panel sections 680 wide and centred and at 900 across the width between the insets, body media centred, body video box is its frame`);
    await page.close();
  }

  // A lone picture and a lone video hold the reading column as any element
  // does (ОВ1): the window stacks at the article's width, and the frame
  // stands centred in the column at the top of the text.
  {
    const {page,errors,resize}=await openElement('image',1600);
    const content=contentWidth(images['photo.png']);
    const beside=lastWidthBesidePanel((await resize(1600)).pad,COLUMN),stacked=beside-1;
    for(const width of [1600,beside,stacked]){
      const geometry=await resize(width);
      const label=`picture at ${width}`;
      near(geometry.image.width,content,`${label}: frame width at the height limit`);
      near(geometry.column.width,COLUMN,`${label}: the reading column`);
      near(geometry.image.left-geometry.column.left,geometry.column.right-geometry.image.right,`${label}: frame centred in the column`);
      near(geometry.image.top,geometry.scroll.top+geometry.pad,`${label}: frame at the top of the text, an inset under the scroll's edge`);
      if(width>=beside){
        const margin=assertCentredBesidePanel(geometry,geometry.column,label);
        if(width===beside)near(margin,geometry.pad,`${label}: margins at the inset`);
      }else{
        assert(assertStacked(geometry,geometry.column,label),`${label}: panel sections held by the reading column`);
      }
    }
    assert.deepEqual(errors,[]);
    console.log(`PASS picture: ${content} wide, centred in the 680 column at its top, beside the panel at 1600 and ${beside}, stacked at ${stacked}`);
    await page.close();
  }

  {
    const {page,errors,resize}=await openElement('video',1600);
    const beside=lastWidthBesidePanel((await resize(1600)).pad,COLUMN),stacked=beside-1;
    for(const width of [1600,beside,stacked]){
      const geometry=await resize(width);
      const label=`video at ${width}`;
      assert.equal(geometry.videos.length,1,`${label}: the element's video`);
      const [video]=geometry.videos;
      assertVideoFillsFrame(video,1080/1920,label);
      near(video.frame.left-geometry.column.left,geometry.column.right-video.frame.right,`${label}: frame centred in the column`);
      near(video.frame.top,geometry.scroll.top+geometry.pad,`${label}: frame at the top of the text`);
      if(width>=beside){
        const margin=assertCentredBesidePanel(geometry,geometry.column,label);
        if(width===beside)near(margin,geometry.pad,`${label}: margins at the inset`);
      }else{
        assert(assertStacked(geometry,geometry.column,label),`${label}: panel sections held by the reading column`);
      }
    }
    assert.deepEqual(errors,[]);
    console.log(`PASS video: box is its frame, centred in the 680 column at its top, beside the panel at 1600 and ${beside}, stacked at ${stacked}`);
    await page.close();
  }

  // A record of 1077 × 1500 whose file is 1920 × 1080 (Р6): once the original
  // loads, the frame is 16:9, the content's width follows it (680 at the
  // height limit of a 800 tall window) and the controls stand at the
  // picture's corner, not over empty space.
  {
    const {page,errors}=await openElement('wrong',1600);
    await page.waitForFunction(()=>document.querySelector('[data-detail-image]')?.style.aspectRatio==='1920 / 1080',null,{timeout:COLD_START_MS});
    await page.waitForTimeout(150);
    const geometry=await measure(page);
    const controls=await page.evaluate(()=>{const r=document.querySelector('[data-detail-media-action-menu]').getBoundingClientRect();return {right:r.right,top:r.top};});
    near(geometry.image.width,COLUMN,'wrong size: frame as wide as the column');
    assert(Math.abs(geometry.image.width/geometry.image.height-1920/1080)<0.01,'wrong size: frame in the picture\'s own proportion');
    assertCentredBesidePanel(geometry,geometry.column,'wrong size at 1600');
    near(controls.right,geometry.image.right-8,'wrong size: controls at the picture\'s right edge');
    near(controls.top,geometry.image.top+8,'wrong size: controls at the picture\'s top edge');
    assert.deepEqual(errors,[]);
    console.log('PASS wrong size: stored 1077 × 1500, loaded 1920 × 1080: frame 16:9 at 680, centred beside the panel, controls at the picture\'s corner');
    await page.close();
  }

  // The player of a YouTube line of the text (М4): a row of the article's
  // media like the picture after it, at the column's width where the
  // picture keeps its own, 16:9, with the picture's space over and under its
  // row, and its link under the frame inside the row. The player's page and
  // the cover are served here; nothing is asked of the network.
  {
    const page=await browser.newPage({viewport:{width:1600,height:HEIGHT}});
    const errors=[],outside=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==vite.origin){outside.push(url.href);return route.abort();}
      if(url.pathname.startsWith('/player/'))return route.fulfill({contentType:'text/html',body:'<html><body style="margin:0;background:#000"></body></html>'});
      if(url.pathname.startsWith('/media/'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="100%" height="100%" fill="orange"/></svg>'});
      return route.continue();
    });
    await page.goto(new URL('/__detail-image-audit?sample=youtube',vite.origin).href,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('[data-youtube-source-player] iframe',{timeout:COLD_START_MS});
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(150);
    const geometry=await page.evaluate(()=>{
      const box=node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
      const rows=[...document.querySelectorAll('[data-article-media-stack]')].map(stack=>({
        frame:box(stack.querySelector(':scope > [data-detail-media-action-frame]')),
        player:stack.querySelector('[data-youtube-source-player]')!==null,
        over:stack.getBoundingClientRect().top-stack.previousElementSibling.getBoundingClientRect().bottom,
        under:stack.nextElementSibling.getBoundingClientRect().top-stack.getBoundingClientRect().bottom,
        inside:{top:stack.querySelector(':scope > [data-detail-media-action-frame]').getBoundingClientRect().top-stack.getBoundingClientRect().top,bottom:stack.getBoundingClientRect().bottom-stack.querySelector(':scope > [data-detail-media-action-frame]').getBoundingClientRect().bottom},
      }));
      const player=document.querySelector('[data-youtube-source-player]');
      return {
        column:box(document.querySelector('[data-detail-article-column]')),
        rows,
        players:document.querySelectorAll('[data-youtube-source-player]').length,
        placement:player.getAttribute('data-youtube-player-placement'),
        surface:box(player.querySelector('[data-source-video-surface]')),
        frame:box(player.querySelector('iframe')),
        source:player.querySelector('iframe').getAttribute('src'),
        link:box(player.querySelector('a')),
        pictures:[...document.querySelectorAll('img')].map(image=>image.getAttribute('src')),
      };
    });
    assert.equal(geometry.players,1,'youtube line: one player');
    assert.equal(geometry.placement,'body','youtube line: the player stands in the text');
    assert.equal(geometry.rows.length,2,'youtube line: the player\'s row and the picture\'s');
    const [video,picture]=geometry.rows;
    assert(video.player&&!picture.player,'youtube line: the player first, as written');
    near(geometry.column.width,COLUMN,'youtube line: the article holds the reading column');
    near(video.frame.width,COLUMN,'youtube line: the player\'s row as wide as the column');
    near(video.frame.left,geometry.column.left,'youtube line: the row from the column\'s left edge');
    near(geometry.surface.width,COLUMN,'youtube line: the frame as wide as the column');
    near(geometry.surface.height,COLUMN*9/16,'youtube line: the frame 16:9');
    for(const side of ['left','top','width','height'])near(geometry.frame[side],geometry.surface[side],`youtube line: the player ${side} equals its frame`);
    assert(geometry.source.endsWith('/player/dQw4w9WgXcQ'),'youtube line: the player\'s page is the local one of its video');
    near(picture.frame.width,600,'youtube line: the picture keeps its own width');
    near(picture.frame.left-geometry.column.left,geometry.column.right-picture.frame.right,'youtube line: the picture centred in the column');
    near(video.over,picture.over,'youtube line: the space over the player\'s row is a picture\'s');
    near(video.under,picture.under,'youtube line: the space under the player\'s row is a picture\'s');
    near(video.inside.top,picture.inside.top,'youtube line: no space of the player\'s own over it');
    near(video.inside.bottom,picture.inside.bottom,'youtube line: no space of the player\'s own under it');
    assert(geometry.link.top>=geometry.surface.bottom-0.5&&geometry.link.bottom<=video.frame.bottom+0.5,'youtube line: Open Original under the frame, inside the row');
    assert(!geometry.pictures.some(src=>src?.includes('youtube.com')),'youtube line: no picture with the video\'s address');
    assert.deepEqual(outside,[],'youtube line: nothing asked of the network');
    assert.deepEqual(errors,[]);
    console.log(`PASS youtube line: the player's row ${COLUMN} wide in the column, frame 16:9, the picture's space over (${video.over}) and under (${video.under}) it, its link inside the row, nothing asked of the network`);
    await page.close();
  }

  // The panel's own scroll (Р8): in a window too short for its sections the
  // column is as tall as the open element and scrolls under the pointer to its
  // last section.
  {
    const {page,errors}=await openElement('panel',1600,SHORT);
    await page.waitForFunction(()=>document.querySelectorAll('[data-related-note-item]').length===16,null,{timeout:COLD_START_MS});
    const rest=await measure(page);
    assert.equal(rest.mode,'rail','panel: beside the content');
    near(rest.panel.top,rest.scroll.top,'panel: from the top of the open element');
    near(rest.panel.bottom,rest.scroll.bottom,'panel: down to its bottom, no lower');
    const [first]=rest.panelSections,last=rest.panelSections.at(-1);
    assert(last.bottom>rest.panel.bottom,`panel: the last section under the bottom edge at rest (${last.bottom} against ${rest.panel.bottom})`);
    await page.mouse.move(first.left+first.width/2,first.top+first.height/2);
    for(let turn=0;turn<10;turn+=1){
      await page.mouse.wheel(0,400);
      if(await page.evaluate(()=>{const node=document.querySelector('[data-metadata-scroll]');return node.scrollTop+node.clientHeight>=node.scrollHeight-1;}))break;
      await page.waitForTimeout(50);
    }
    await page.waitForFunction(()=>{const node=document.querySelector('[data-metadata-scroll]');return node.scrollTop>0&&node.scrollTop+node.clientHeight>=node.scrollHeight-1;},null,{timeout:5000});
    // The last section may be taller than the window: its end is what must
    // come into view, and the pointer must reach what shows of it.
    const end=await measure(page),lastAtEnd=end.panelSections.at(-1);
    assert(lastAtEnd.bottom>end.panel.top&&lastAtEnd.bottom<=end.panel.bottom,`panel: the end of the last section in view at the end (${lastAtEnd.bottom} in ${end.panel.top} to ${end.panel.bottom})`);
    assert(await page.evaluate(()=>{
      const last=[...document.querySelectorAll('[data-detail-panel-section]')].at(-1),box=last.getBoundingClientRect();
      const top=Math.max(box.top,document.querySelector('[data-metadata-scroll]').getBoundingClientRect().top);
      return last.contains(document.elementFromPoint(box.left+box.width/2,(top+box.bottom)/2));
    }),'panel: the pointer reaches the last section');
    assert.deepEqual(errors,[]);
    console.log(`PASS panel: at 1600 × ${SHORT} the column is the open element's height and scrolls under the pointer to its last section`);
    await page.close();
  }

  // One rule for every element (SPEC_OPEN_ELEMENT_UNIFIED.md, ОЭ9), on the
  // editing page with its made-up backend: the element opens straight in the
  // editor, as in the app. A landscape picture and video, so the place under
  // them stays in the window.
  const OPEN_IMAGES={'A photo.jpg':[4000,3000]};
  async function openNote(query){
    const page=await browser.newPage({viewport:{width:1600,height:HEIGHT}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/media/*',async route=>{
      const name=decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
      // No video and no PDF is served: the frame comes from the record.
      if(/\.(?:mp4|pdf)$/.test(name))return route.fulfill({status:404,body:''});
      const [w,h]=OPEN_IMAGES[name]??[64,64];
      await route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="orange"/></svg>`});
    });
    await page.goto(new URL(`/__editing?${query}`,vite.origin).href,{waitUntil:'domcontentloaded',timeout:COLD_START_MS});
    await page.waitForSelector('[data-detail-layout-mode]',{timeout:COLD_START_MS});
    if(!query.includes('editing=off'))await page.waitForSelector('.mine-note-editor .cm-content',{timeout:COLD_START_MS});
    await page.evaluate(()=>document.fonts.ready);
    await page.waitForTimeout(300);
    const state=()=>page.evaluate(async()=>({
      text:await window.__editing.editor.text(),
      selection:await window.__editing.editor.selection(),
      inText:document.activeElement?.closest('.cm-content')!==null&&document.activeElement?.closest('.cm-content')!==undefined,
    }));
    const frameOf=selector=>page.evaluate(selector=>{const node=document.querySelector(selector);if(!node)return null;const r=node.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height};},selector);
    return {page,errors,state,frameOf};
  }
  function sameBox(actual,expected,label){
    assert(actual&&expected,`${label}: the frame stands`);
    for(const side of ['left','top','width','height'])near(actual[side],expected[side],`${label}: ${side}`);
  }

  // A lone picture and a lone video: the 680 column, the frame at the top of
  // the text; a click under the frame puts the caret on the empty last line
  // under it, and neither five letters nor their erasing move the frame or
  // that line (ОЭ3, ОЭ4, Л8.6). Escape at once after the letters takes the
  // caret out of the text (Л16): the query the editor waits on after a
  // keystroke does not keep the key.
  for(const [body,selector,embed] of [['lone-picture','[data-detail-image]','![[A photo.jpg]]'],['lone-video','[data-detail-video]','![[A clip.mp4]]']]){
    const {page,errors,state,frameOf}=await openNote(`body=${body}`);
    const geometry=await measure(page);
    const frame=await frameOf(selector);
    near(geometry.column.width,COLUMN,`${body}: the reading column`);
    near(frame.top,geometry.scroll.top+geometry.pad,`${body}: the frame at the top of the text, an inset under the scroll's edge`);
    near(frame.left-geometry.column.left,geometry.column.left+geometry.column.width-(frame.left+frame.width),`${body}: the frame centred in the column`);
    assert.equal((await state()).inText,false,`${body}: the element opens with no caret (СК4)`);
    await page.mouse.click(geometry.column.left+geometry.column.width/2,frame.top+frame.height+60);
    const clicked=await state();
    assert(clicked.inText,`${body}: a click under the frame puts the caret in the text`);
    assert.equal(clicked.selection.head,clicked.text.length,`${body}: the caret at the end of the text, the empty line under the frame`);
    const lastLine=()=>frameOf('.cm-content > .cm-line:last-child');
    const line=await lastLine();
    near(line.top-(frame.top+frame.height),20,`${body}: the empty last line 20 px under the frame`);
    for(const letter of 'Hello'){
      await page.keyboard.type(letter);
      await page.waitForTimeout(30);
      sameBox(await frameOf(selector),frame,`${body}: the frame after "${letter}"`);
      near((await lastLine()).top,line.top,`${body}: the line after "${letter}"`);
    }
    assert.equal((await state()).text,`${embed}\nHello`,`${body}: the letters stand under the embed`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);
    assert.equal((await state()).inText,false,`${body}: Escape at once after the letters takes the caret out of the text`);
    await page.mouse.click(geometry.column.left+geometry.column.width/2,frame.top+frame.height+60);
    for(let index=0;index<5;index+=1){
      await page.keyboard.press('Backspace');
      await page.waitForTimeout(30);
      sameBox(await frameOf(selector),frame,`${body}: the frame after erasing letter ${index+1}`);
      near((await lastLine()).top,line.top,`${body}: the line after erasing letter ${index+1}`);
    }
    assert.equal((await state()).text,`${embed}\n`,`${body}: the text as it was`);
    assert.deepEqual(errors,[]);
    console.log(`PASS ${body}: column ${COLUMN}, frame at the top of the text and centred, a click under it gives the caret, five letters and their erasing move neither the frame nor the line, Escape right after them leaves the text`);
    await page.close();
  }

  // From the keyboard (ОЭ4): Tab from the root into the text at the start of
  // the picture's line, End to its end, where the picture's record stands over
  // it and the picture goes down a line (ОЭ3, row 8; Л5.3), Escape out of the
  // text, where the caret leaves the line, the record hides and the picture
  // stands where it opened (Л5.3, Л16); Tab back in after CodeMirror's two
  // seconds of Tab moving the focus, the caret on the picture's line again
  // with its record, Enter and letters on a line of their own under the
  // picture, which stands where it opened.
  {
    const {page,errors,state,frameOf}=await openNote('body=lone-picture');
    const frame=await frameOf('[data-detail-image]');
    await page.keyboard.press('Tab');
    const tabbed=await state();
    assert(tabbed.inText,'keyboard: Tab from the root goes into the text');
    assert.equal(tabbed.selection.head,0,'keyboard: the caret at the start of the picture\'s line');
    await page.keyboard.press('End');
    assert.equal((await state()).selection.head,'![[A photo.jpg]]'.length,'keyboard: End at the end of the picture\'s line');
    await page.waitForTimeout(100);
    const revealed=await frameOf('[data-detail-image]');
    const record=await page.evaluate(()=>{const line=document.querySelector('.cm-content > .cm-line');const r=line.getBoundingClientRect();return {text:line.textContent,top:r.top,height:r.height};});
    assert.equal(record.text,'![[A photo.jpg]]','keyboard: the picture\'s record over it with the caret on its line');
    near(record.top,frame.top,'keyboard: the record where the picture stood');
    sameBox(revealed,{...frame,top:frame.top+record.height},'keyboard: the picture a line lower under its record');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    assert.equal((await state()).inText,false,'keyboard: Escape takes the caret out of the text');
    assert(await page.evaluate(()=>document.activeElement?.hasAttribute('data-detail-scroll')),'keyboard: the element\'s root holds the focus');
    const recordShown=()=>page.evaluate(()=>[...document.querySelectorAll('.cm-content > .cm-line')].some(line=>line.textContent==='![[A photo.jpg]]'));
    assert.equal(await recordShown(),false,'keyboard: the record hides on Escape');
    sameBox(await frameOf('[data-detail-image]'),frame,'keyboard: the picture where it opened after Escape');
    await page.waitForTimeout(2100);
    await page.keyboard.press('Tab');
    assert((await state()).inText,'keyboard: Tab from the root goes back into the text');
    await page.waitForTimeout(100);
    assert.equal(await recordShown(),true,'keyboard: the caret back on the picture\'s line shows its record');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Hi');
    assert.equal((await state()).text,'![[A photo.jpg]]\nHi\n','keyboard: the letters on a line of their own under the picture');
    sameBox(await frameOf('[data-detail-image]'),frame,'keyboard: the picture where it stood after the letters');
    assert.deepEqual(errors,[]);
    console.log('PASS keyboard: Tab into the text, End shows the record, Escape out hides it with the picture back in place, Tab back, Enter and letters under the picture');
    await page.close();
  }

  // A file in the text (ОЭ6): its plate centred in the column, 20 px from the
  // text in the reading mode and in the editor, where the blank lines round
  // it are that distance (Л8.6).
  for(const [query,space] of [['body=pdf-in-text&editing=off',20],['body=pdf-in-text',20]]){
    const {page,errors}=await openNote(query);
    const geometry=await measure(page);
    const plate=await page.evaluate(()=>{
      const box=node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};};
      const plate=document.querySelector('[data-detail-file-plate]');
      const lines=[...document.querySelectorAll('.cm-line, [data-article-body] p')].filter(line=>line.textContent.trim().length>0).map(box);
      return {plate:box(plate),lines};
    });
    near(plate.plate.left-geometry.column.left,geometry.column.right-plate.plate.right,`${query}: the plate centred in the column`);
    const over=plate.lines.filter(line=>line.bottom<=plate.plate.top+0.5).at(-1),under=plate.lines.find(line=>line.top>=plate.plate.bottom-0.5);
    near(plate.plate.top-over.bottom,space,`${query}: the space over the plate`);
    near(under.top-plate.plate.bottom,space,`${query}: the space under the plate`);
    assert.deepEqual(errors,[]);
    console.log(`PASS ${query}: the plate centred, ${space} px from the text over and under it`);
    await page.close();
  }

  // A note of the earlier form stands as the same note after its conversion
  // (ОЭ5), and in the editor as in the reading mode, which it replaces as the
  // element opens (Л1.2, Л8.6): the picture's frame and the first line of the
  // text in one place.
  {
    const boxes=async query=>{
      const {page,errors,frameOf}=await openNote(query);
      const line=await page.evaluate(()=>{const node=[...document.querySelectorAll('.cm-line, [data-article-body] p')].find(line=>line.textContent.includes('Текст под картинкой'));const range=document.createRange();range.selectNodeContents(node);const r=range.getClientRects()[0];return {left:r.left,top:r.top,width:0,height:r.height};});
      const frame=await frameOf('[data-detail-image]');
      assert.deepEqual(errors,[]);
      await page.close();
      return {frame,line};
    };
    const converted=await boxes('body=picture-and-text'),earlier=await boxes('body=picture-and-text&form=earlier'),reading=await boxes('body=picture-and-text&form=earlier&editing=off');
    sameBox(earlier.frame,converted.frame,'earlier form: the picture\'s frame');
    sameBox(earlier.line,converted.line,'earlier form: the first line of the text');
    sameBox(earlier.frame,reading.frame,'earlier form: the picture\'s frame in the editor and the reading mode');
    near(earlier.line.top,reading.line.top,'earlier form: the first line of the text in the editor and the reading mode');
    console.log('PASS earlier form: the picture of the `file` property and the text under it stand where the converted note has them, and where the reading mode has them');
  }

  // An empty element: a click in the middle of the column puts the caret in
  // its one line (ОЭ4).
  {
    const {page,errors,state}=await openNote('body=empty');
    const geometry=await measure(page);
    await page.mouse.click(geometry.column.left+geometry.column.width/2,(geometry.scroll.top+geometry.scroll.bottom)/2);
    const clicked=await state();
    assert(clicked.inText,'empty: a click in the middle of the column puts the caret in the text');
    assert.equal(clicked.text,'','empty: the text is empty');
    assert.deepEqual(errors,[]);
    console.log('PASS empty: a click in the middle of the column gives the caret');
    await page.close();
  }
}finally{await browser?.close();await vite.close();}

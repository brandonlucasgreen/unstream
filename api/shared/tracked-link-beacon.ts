// Tracked links on the release page (docs/specs/artist-plan-spec.md): an inline script that counts a
// visit that arrived with `?l=<code>`, and the store clicks in that visit. In the browser, not while
// rendering, for the reason release-view-beacon.ts gives: the page is served from a CDN.
//
// The artist page does the same in the app (apps/web/src/services/analytics.ts). The two share the
// sessionStorage keys in artist-plan.ts, so a visit that starts on one page and buys from the other
// still counts, and moving between them never counts the visit twice.

import { LINK_CLICK_PREFIX, LINK_VISIT_PREFIX, TRACKED_LINK_CODE_REGEX, TRACKED_VISIT_KEY, trackedVisitCountedKey } from './artist-plan.ts';

/** A value as a JavaScript literal that can't close the script element. */
const literal = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

/** `a.buy` is the release page's store button (api/edge/release-page.ts). */
export function trackedLinkBeaconHtml(artistSlug: string): string {
  return `<script>(function(){
  if(navigator.webdriver)return;
  var slug=${literal(artistSlug)};
  function send(metric){fetch('/api/analytics/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:slug,metric:metric}),keepalive:true}).catch(function(){})}
  function read(key){try{return sessionStorage.getItem(key)}catch(_){return null}}
  function write(key,value){try{sessionStorage.setItem(key,value)}catch(_){}}
  var code=new URLSearchParams(location.search).get('l');
  if(code&&${TRACKED_LINK_CODE_REGEX}.test(code)){
    write(${literal(TRACKED_VISIT_KEY)},JSON.stringify({slug:slug,code:code}));
    var counted=${literal(trackedVisitCountedKey(artistSlug, ''))}+code;
    if(!read(counted)){write(counted,'1');send(${literal(LINK_VISIT_PREFIX)}+code)}
  }else{
    var visit=null;
    try{visit=JSON.parse(read(${literal(TRACKED_VISIT_KEY)}))}catch(_){}
    // A write always regex-checks the code, so re-check what comes back: the key may hold
    // anything a same-origin script wrote, and every use of code builds a metric name.
    code=visit&&visit.slug===slug&&typeof visit.code=='string'&&${TRACKED_LINK_CODE_REGEX}.test(visit.code)?visit.code:null;
  }
  if(!code)return;
  document.addEventListener('click',function(event){
    var store=event.target.closest&&event.target.closest('a.buy');
    if(store)send(${literal(LINK_CLICK_PREFIX)}+code+':'+store.getAttribute('data-platform'));
  });
})();</script>`;
}

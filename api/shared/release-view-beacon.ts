// The release page's counts for the artist's Analytics page: a view of the release
// (`release_view:<release id>`) and each click through to a store (`click:<platform>`, the same
// metric the artist page sends). See api/functions/artist-activity.ts.
//
// A script in the page rather than a count taken while rendering, because the page is served
// from Netlify's CDN for an hour at a time (`cache = "manual"`, release-page.ts): a server-side
// count would see one view per hour per release, however many people came. The browser that
// actually shows the page is the only thing that knows it was viewed.
//
// It skips browsers driven by automation (`navigator.webdriver`), which is most crawlers that run
// scripts at all. Shared with Node so the escaping can be tested; the edge function imports it.

/** A value as a JavaScript literal that can't close the script element. */
const literal = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

/** `a.buy` is the release page's store button; its `data-platform` is the store's platform id. */
export function releaseViewBeaconHtml(artistSlug: string, releaseId: string): string {
  return `<script>(function(){
  if(navigator.webdriver)return;
  function send(metric){try{fetch('/api/analytics/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:${literal(artistSlug)},metric:metric}),keepalive:true}).catch(function(){})}catch(_){}}
  send(${literal(`release_view:${releaseId}`)});
  document.addEventListener('click',function(event){
    var store=event.target.closest&&event.target.closest('a.buy');
    if(store)send('click:'+store.getAttribute('data-platform'));
  });
})();</script>`;
}

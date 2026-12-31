// The print view: a Share's document as it is, plus a script that opens the browser's print dialog once it has loaded.

const PRINT_HELPER = `<style data-htmlgate-print>@page{margin:12mm}@media print{html,body{height:auto!important;max-height:none!important;overflow:visible!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}h1,h2,h3,h4,h5,h6{break-after:avoid;page-break-after:avoid}thead{display:table-header-group}tr,figure,pre,blockquote{break-inside:avoid}}</style><script data-htmlgate-print id="htmlgate-print-ready">(function(){var d=false,XL="http://www.w3.org/1999/xlink";function cleanBase(){var b=document.querySelector("base[data-htmlgate-base]");if(b)b.remove();var ls=document.querySelectorAll("a,area");for(var i=0;i<ls.length;i++){var el=ls[i],h=typeof el.href==="string"?el.href:(el.href&&el.href.baseVal)||el.getAttribute("href")||el.getAttributeNS(XL,"href")||"",p="";try{p=h?new URL(h,location.href).pathname:""}catch(e){}if(p.indexOf("/f/")===0){el.removeAttribute("href");el.removeAttributeNS(XL,"href")}}}function go(){if(d)return;d=true;var r=document.fonts&&document.fonts.ready?document.fonts.ready:Promise.resolve();r.then(function(){setTimeout(function(){cleanBase();window.print()},120)},function(){cleanBase();window.print()})}if(document.readyState==="complete")go();else window.addEventListener("load",go,{once:true})})();</script>`;

// What can come before a document's first content: spaces, comments, the doctype, <html> and <head>. A comment ends where a
// browser ends it, at "<!-->" and "--!>" too. One that never ends takes the rest, so its end is not looked for twice.
const PREAMBLE = /^(?:\s+|<!--(?:-?>|[^]*?(?:--!?>|$))|<[!?][^>]*>|<(?:html|head)(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>)*/i;

/** `base` is where a site's own links resolve. */
export function withPrintHelper(doc: string, base?: string): string {
  // A print view may paint before the widest table row arrives. Browsers that can wait for the helper, which comes last.
  const head = base !== undefined ? `<base data-htmlgate-base href="${base}">`
    : /<table[\s/>]/i.test(doc) ? '<link rel="expect" href="#htmlgate-print-ready" blocking="render">' : "";
  const at = PREAMBLE.exec(doc)![0].length;
  return doc.slice(0, at) + head + doc.slice(at) + PRINT_HELPER;
}

(function () {
  // currentScript becomes null after DOMContentLoaded, capture it at load time.
  var script = document.currentScript;
  if (!script) return;
  var publicId = script.getAttribute('data-public-id');
  if (!publicId || !/^[A-Za-z0-9_-]+$/.test(publicId)) return;
  var title = script.getAttribute('data-title') || '在线客服';
  var configured = script.getAttribute('data-support-origin') || new URL(script.src, document.baseURI).origin;
  var origin;
  try {
    var parsed = new URL(configured);
    if (!/^https?:$/.test(parsed.protocol)) return;
    origin = parsed.origin;
  } catch (_) { return; }

  function initWidget() {
    var container = document.createElement('div');
    container.id = 'aics-widget-container';
    container.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:999999;max-width:calc(100vw - 40px)';
    var button = document.createElement('button');
    button.innerText = title;
    button.setAttribute('aria-expanded','false');
    button.style.cssText = 'background:#233e34;color:#fff;border:none;border-radius:20px;padding:10px 16px;cursor:pointer;box-shadow:0 6px 16px #0002';
    var iframe = document.createElement('iframe');
    iframe.title=title;
    iframe.style.cssText = 'width:360px;max-width:100%;height:560px;max-height:calc(100vh - 100px);border:none;border-radius:12px;box-shadow:0 10px 24px #0003;display:none;margin-top:10px';
    iframe.loading='lazy';
    iframe.referrerPolicy='no-referrer';
    iframe.src=origin+'/support/'+encodeURIComponent(publicId)+'?embed=1';
    button.onclick=function () {
      var open=iframe.style.display==='none';
      iframe.style.display=open?'block':'none';button.setAttribute('aria-expanded',String(open));
    };
    container.appendChild(button);
    container.appendChild(iframe);
    document.body.appendChild(container);
  }
  if (document.readyState==='complete'||document.readyState==='interactive') initWidget();
  else document.addEventListener('DOMContentLoaded',initWidget,{once:true});
})();

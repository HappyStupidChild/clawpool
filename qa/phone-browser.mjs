import {chromium,webkit} from 'playwright-core';

// Both engines use an isolated test home. The WebKit run exercises a second
// engine with touch input, without claiming to reproduce an actual iPhone.
export function launchPhone(tmp) {
  const env={PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp};
  if(process.argv.includes('--webkit'))return webkit.launch({headless:true,env});
  return chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env,args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
}

// Keep the controller unreachable until the explicit reconnect. An offline
// event alone leaves /api/state live, so the next poll can legitimately
// recover while we are still releasing an older, delayed response.
const dropState=route=>route.abort();
export async function controllerOffline(page,offline){
  const state=new URL('/api/state',page.url()).href;
  if(offline){
    await page.route(state,dropState);
    await page.evaluate(async()=>{
      window.dispatchEvent(new Event('offline'));
      await refresh(false);
    });
    await page.waitForSelector('#warning',{state:'visible'});
  }else{
    await page.unroute(state,dropState);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  }
}

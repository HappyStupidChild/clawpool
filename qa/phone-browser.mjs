import {chromium,webkit} from 'playwright-core';

// Both engines use an isolated test home. The WebKit run exercises a second
// engine with touch input, without claiming to reproduce an actual iPhone.
export function launchPhone(tmp) {
  const env={PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,XDG_CACHE_HOME:tmp,XDG_CONFIG_HOME:tmp};
  if(process.argv.includes('--webkit'))return webkit.launch({headless:true,env});
  return chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    env,args:['--disk-cache-dir='+tmp,'--disable-background-networking','--no-first-run','--disable-sync','--no-default-browser-check']});
}

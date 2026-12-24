// Exercise the same two-level navigation that an operator uses.
export async function navTarget(p,selector){
  selector=selector.replace('nav [href=', 'nav a[href=');
  const a=p.locator(selector);
  if(await a.isVisible())return selector;
  const group=await a.getAttribute('data-section');
  if(!group||await a.evaluate(el=>el.hidden))throw Error('Unavailable navigation item '+selector);
  if(await p.isVisible('#moduleBar')){
    await p.click('#moduleBar [data-module="'+group+'"]');
    return selector;
  }
  await p.click('#more');
  return selector.replace(/^nav /,'#moreLinks ');
}

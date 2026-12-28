/** @jest-environment node */
import fs from 'fs';
import vm from 'vm';
import path from 'path';

const read=(location:string)=>fs.readFileSync(path.resolve(process.cwd(),'..',location),'utf8');
function runWidget(attributes:Record<string,string>){
  const body:any={children:[],appendChild(element:any){this.children.push(element);}};
  const createElement=(tag:string)=>({tag,children:[] as any[],style:{},appendChild(element:any){this.children.push(element);},setAttribute() {}});
  const document={
    readyState:'complete',baseURI:'https://merchant.example',
    currentScript:{src:'https://support.example/static/widget.js',getAttribute:(key:string)=>attributes[key]},
    createElement,body,
  };
  vm.runInNewContext(read('backend/static/widget.js'),{document,URL,encodeURIComponent});
  return body.children;
}
test('widget accepts only public ID and emits scoped support URL',()=>{
  const [container]=runWidget({'data-public-id':'public123','data-tenant-key':'secret'});
  expect(container.children[1].src).toBe('https://support.example/support/public123?embed=1');
  expect(runWidget({'data-tenant-key':'secret'})).toHaveLength(0);
  expect(runWidget({'data-public-id':'../admin'})).toHaveLength(0);
});
test('nginx confines third-party framing to the explicit public support path',()=>{
  const conf=read('docker/nginx.conf');
  const framed=conf.match(/location ~ \^\/support\/\[A-Za-z0-9_-\]\+\$ \{([^}]+)\}/)?.[1];
  expect(framed).toContain('frame-ancestors http: https:');
  expect(framed).not.toContain('X-Frame-Options');
  expect(conf.match(/location \/ \{([^}]+)\}/)?.[1]).toContain('X-Frame-Options "SAMEORIGIN"');
});

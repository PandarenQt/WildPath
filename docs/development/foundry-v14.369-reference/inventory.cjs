const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const acorn = require('internal/deps/acorn/acorn/dist/acorn');
const root = 'C:/Program Files/Foundry Virtual Tabletop/resources/app';
const out = path.resolve('outputs');
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const parse = (s, comments=[]) => acorn.parse(s, {ecmaVersion:'latest', sourceType:'module', locations:true, onComment:comments, allowHashBang:true});
function walk(n, visit, parent=null) {
  if (!n || typeof n !== 'object') return;
  if (n.type) visit(n, parent);
  for (const [k,v] of Object.entries(n)) {
    if (k === 'loc') continue;
    if (Array.isArray(v)) for (const c of v) walk(c,visit,n);
    else if (v && typeof v === 'object') walk(v,visit,n);
  }
}
function files(dir) {
  return fs.readdirSync(path.join(root,dir), {withFileTypes:true}).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : /\.(m?js)$/.test(e.name) ? [`${dir}/${e.name}`] : []);
}
const hooks=[], wrappers=[], docs=[], classes=[], methods=[], exportRows=[], configs=[], sources=[], failures=[], documentNames=new Set(), hookOptions=[];
function scan(file, group) {
  const buffer=fs.readFileSync(path.join(root,file)), s=buffer.toString('utf8'), comments=[];
  const record={file,group,bytes:buffer.length,sha256:hash(buffer)};
  sources.push(record);
  let ast;
  try { ast=parse(s,comments); record.parsed=true; } catch(e) { record.parsed=false; failures.push({file,error:e.message}); return; }
  const code=n => s.slice(n.start,n.end);
  const preceding=n => comments.findLast(c=>c.end<=n.start && /^\s*(export\s+(default\s+)?)?$/.test(s.slice(c.end,n.start)))?.value || '';
  function configObject(obj,prefix) {
    if (obj?.type !== 'ObjectExpression') return;
    for (const p of obj.properties) {
      if (p.type!=='Property') continue;
      const key=p.key.name ?? p.key.value ?? `[${code(p.key)}]`;
      const name=`${prefix}.${key}`;
      configs.push({path:name,file,line:p.loc.start.line,valueKind:p.value.type});
      configObject(p.value,name);
    }
  }
  walk(ast,(n,parent)=>{
    if (n.type==='CallExpression' && n.callee.type==='MemberExpression') {
      const object=code(n.callee.object), method=n.callee.property.name ?? n.callee.property.value;
      if (['call','callAll'].includes(method) && /(?:^|\.)(?:Hooks(?:\$\d+)?|hooks)$/.test(object)) {
        const first=n.arguments[0];
        const literal=first?.type==='Literal' && typeof first.value==='string';
        hooks.push({group,file,line:n.loc.start.line,dispatch:method,name:literal?first.value:null,eventExpression:first?code(first):'',arguments:n.arguments.slice(1).map(code),resultContext:parent?.type,conditionalCandidate:method==='call' && parent?.type!=='ExpressionStatement'});
      }
      if (['callHook','_callHooks','#callHooks','_doEvent','_createContextMenu'].includes(method) || n.callee.property.type==='PrivateIdentifier' && n.callee.property.name==='callHooks') {
        wrappers.push({group,file,line:n.loc.start.line,callee:code(n.callee),arguments:n.arguments.map(code)});
      }
    }
    if (group!=='source') return;
    if (file==='common/constants.mjs' && n.type==='VariableDeclarator' && ['PRIMARY_DOCUMENT_TYPES','EMBEDDED_DOCUMENT_TYPES'].includes(n.id.name)) {
      for (const e of n.init.arguments[0].elements) documentNames.add(e.value);
    }
    if (n.type==='Property' && (n.key.name??n.key.value)==='hookName') hookOptions.push({file,line:n.loc.start.line,expression:code(n.value)});
    if (/^Export/.test(n.type)) exportRows.push({file,line:n.loc.start.line,kind:n.type,from:n.source?.value??null,names:n.specifiers?.map(x=>x.exported?.name??x.exported?.value).filter(Boolean)??[n.declaration?.id?.name].filter(Boolean)});
    if (n.type==='FunctionDeclaration' && file==='client/hooks.mjs') {
      const doc=preceding(n);
      docs.push({name:n.id.name,file,line:n.loc.start.line,parameters:n.params.map(code),category:doc.match(/@category\s+([^\r\n]+)/)?.[1]?.trim()??'',deprecated:/@deprecated/.test(doc),returnDeclaration:doc.match(/@returns?\s+([^\r\n]+)/)?.[1]?.trim()??null});
    }
    if (n.type==='ClassDeclaration' || n.type==='ClassExpression') {
      const name=n.id?.name??'(anonymous)', classDoc=preceding(n);
      classes.push({name,extends:n.superClass?code(n.superClass):null,file,line:n.loc.start.line,internal:/@internal|@private/.test(classDoc)});
      for (const m of n.body.body) {
        if (!m.key) continue;
        const doc=preceding(m), privateName=m.key.type==='PrivateIdentifier';
        methods.push({class:name,name:(privateName?'#':'')+(m.key.name??m.key.value??code(m.key)),kind:m.kind??m.type,static:!!m.static,async:!!m.value?.async,parameters:m.value?.params?.map(code)??[],visibility:privateName?'private':doc.match(/@(private|protected|internal|public)\b/)?.[1]??'unspecified',deprecated:/@deprecated/.test(doc),file,line:m.loc.start.line});
      }
    }
    if (/config\.mjs$/.test(file)) {
      if (file==='client/config.mjs' && n.type==='ExportNamedDeclaration' && n.declaration?.type==='VariableDeclaration') {
        for (const d of n.declaration.declarations) {
          configs.push({path:`CONFIG.${d.id.name}`,file,line:d.loc.start.line,valueKind:d.init?.type});
          configObject(d.init,`CONFIG.${d.id.name}`);
        }
      }
      if (n.type==='VariableDeclarator' && n.id.name==='CONFIG') configObject(n.init,'CONFIG');
      if (n.type==='AssignmentExpression' && /^CONFIG(?:\.|$)/.test(code(n.left))) configObject(n.right,code(n.left));
      if (n.type==='ExportDefaultDeclaration' && n.declaration.type==='ObjectExpression') configObject(n.declaration,'CONFIG');
    }
  });
}
// Check the parser/inventory assumptions without running any Foundry code.
const sample=parse('Hooks.call(`preCreate${type}`, doc); Hooks.callAll("ready"); // Hooks.call("fake")');
let checked=0; walk(sample,n=>{if(n.type==='CallExpression') checked++;}); assert.equal(checked,2);
for (const file of [...files('client'),...files('common')].sort()) scan(file,'source');
scan('public/scripts/foundry.mjs','bundle');
for (const file of [...files('dist'),'main.js','main.mjs'].sort()) scan(file,'server');
assert(docs.some(d=>d.name==='ready'));
assert(hooks.some(h=>h.group==='source'&&h.name==='ready'));
assert(hooks.some(h=>h.eventExpression.includes('preCreate${type}')));
assert(configs.some(c=>c.path==='CONFIG.Actor.documentClass'));
const signature=h=>JSON.stringify([h.dispatch,h.name??h.eventExpression]);
const sourceSignatures=hooks.filter(h=>h.group==='source').map(signature).sort();
const bundleSignatures=hooks.filter(h=>h.group==='bundle').map(signature).sort();
assert.deepEqual(sourceSignatures,bundleSignatures,'Source and shipped bundle hook expressions must match');
fs.mkdirSync(out,{recursive:true});
const save=(name,data)=>fs.writeFileSync(path.join(out,name),JSON.stringify(data,null,2)+'\n');
const documentHookNames=[...documentNames].sort().flatMap(name=>['preCreate','create','preUpdate','update','preDelete','delete'].map(prefix=>prefix+name));
save('hook-catalog.json',{version:'14.369',sourceRoot:root,scope:'Core client/common, shipped browser bundle, dist server and main entrypoints; excludes dependencies and installed systems/modules',documentation:docs,dispatchSites:hooks,wrapperSites:wrappers,hookNameOptions:hookOptions,documentHookNames,documentHookNote:'204 possible names expanded from 34 core document kinds and six backend patterns. Applicability depends on the document and operation path; these are derived names, not runtime observations.'});
save('api-inventory.json',{version:'14.369',sourceRoot:root,classes,members:methods,exports:exportRows,configuration:configs,warning:'Syntactic inventory, not a guarantee of public API. Unspecified visibility must be checked in source and inherited class contracts.'});
const summary={version:'14.369',parser:`Node bundled Acorn ${acorn.version}`,sourceFiles:sources.filter(s=>s.group==='source').length,parsedFiles:sources.filter(s=>s.parsed).length,failures,documentedHooks:docs.length,dispatchSites:Object.fromEntries(['source','bundle','server'].map(g=>[g,hooks.filter(h=>h.group===g).length])),literalNames:[...new Set(hooks.filter(h=>h.group==='source'&&h.name).map(h=>h.name))].length,dynamicSourceSites:hooks.filter(h=>h.group==='source'&&!h.name).length,classes:classes.length,members:methods.length,configPaths:configs.length};
save('source-manifest.json',{summary,sources,packageSha256:hash(fs.readFileSync(path.join(root,'package.json')))});
const esc=s=>String(s??'').replaceAll('|','\\|').replaceAll('\n',' ');
let md='# Foundry 14.369 hook catalogue\n\nGenerated from installed core JavaScript using an AST parser. Exact scope and hashes: `source-manifest.json`. Machine-readable arguments and dispatch sites: `hook-catalog.json`. These are static observations, not runtime tests.\n\n';
md+='## Documented core hook contracts\n\nGeneric names are templates; consult the dynamic-family guide. Deprecated entries are retained for compatibility research.\n\n| Hook | Category | Parameters | Deprecated | Source line |\n|---|---|---|---|---|\n';
for(const d of docs) md+=`| ${esc(d.name)} | ${esc(d.category)} | ${esc(d.parameters.join(', '))} | ${d.deprecated?'yes':''} | ${d.file}:${d.line} |\n`;
md+='\n## Direct dispatch sites in client/shared sources\n\n`call` stops later listeners when a callback returns false. Whether it cancels the underlying operation depends on the caller; inspect the source. `callAll` ignores return values. Arguments are source expressions and their meaning depends on local context.\n\n| Event or expression | Dispatcher | Callback arguments | Source |\n|---|---|---|---|\n';
for(const h of hooks.filter(x=>x.group==='source')) md+=`| ${esc(h.name??h.eventExpression)} | ${h.dispatch} | ${esc(h.arguments.join(', '))} | ${h.file}:${h.line} |\n`;
md+='\n## Wrapper invocation sites\n\nWrappers expand class names, event names, or inherited hooks. JSON retains full arguments.\n\n| Wrapper | Arguments | Source |\n|---|---|---|\n';
for(const h of wrappers.filter(x=>x.group==='source')) md+=`| ${esc(h.callee)} | ${esc(h.arguments.join(', ').slice(0,320))} | ${h.file}:${h.line} |\n`;
fs.writeFileSync(path.join(out,'hook-catalog.md'),md);
let configMd='# Foundry 14.369 configuration index\n\nSyntactic declarations in `client/config.mjs`; values can be nested defaults rather than independent registration slots. Consult the capability reports and source contracts before changing them. Runtime additions and compatibility getters are not exhaustively expanded.\n\n| Configuration path | Initial syntax | Source |\n|---|---|---|\n';
for(const c of configs) configMd+=`| ${esc(c.path)} | ${c.valueKind} | ${c.file}:${c.line} |\n`;
fs.writeFileSync(path.join(out,'configuration-index.md'),configMd);
let apiMd='# Foundry 14.369 class index\n\nAll 741 class declarations/expressions found in the 780 client/shared JavaScript files, including anonymous classes, mixins, internals and duplicates. This is not a list of 741 public APIs. The machine-readable `api-inventory.json` includes 10,779 class-member records, signatures, explicit visibility/deprecation tags, export declarations and configuration paths. A member without an explicit visibility tag is not automatically public.\n\n| Class | Extends | Internal class tag | Members declared here | Source |\n|---|---|---|---|---|\n';
for(const c of classes) apiMd+=`| ${esc(c.name)} | ${esc(c.extends)} | ${c.internal?'yes':''} | ${methods.filter(m=>m.file===c.file&&m.class===c.name).length} | ${c.file}:${c.line} |\n`;
fs.writeFileSync(path.join(out,'class-index.md'),apiMd);
console.log(JSON.stringify(summary,null,2));


import test from 'node:test';
import assert from 'node:assert/strict';
import {validateMobileAIMessage} from '../web/core/mobile-ai-contract.js';
test('mobile bridge accepts image bytes only, never remote URLs or parser commands',()=>{
 const base={version:1,id:'1',type:'process',image:'data:image/png;base64,aGVsbG8=',options:{translate:true,source:'ja',target:'en'}};
 assert.equal(validateMobileAIMessage(base).image,base.image);
 for(const image of ['https://source.example/page','file:///secret','data:text/html;base64,aGVsbG8='])assert.throws(()=>validateMobileAIMessage({...base,image}),/image/);
 assert.throws(()=>validateMobileAIMessage({...base,type:'sources/search'}),/command/);
 assert.throws(()=>validateMobileAIMessage({...base,options:{source:'not-a-language'}}),/language/);
 assert.equal(validateMobileAIMessage({version:1,id:'1',type:'cancel'}).type,'cancel');
});

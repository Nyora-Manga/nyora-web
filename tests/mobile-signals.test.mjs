import test from 'node:test';
import assert from 'node:assert/strict';
import {combineSignals} from '../web/core/combined-signals.js';
test('reader cancellation works on WebViews without AbortSignal.any',()=>{
 const native=AbortSignal.any;Object.defineProperty(AbortSignal,'any',{value:undefined,configurable:true});
 try{const first=new AbortController(),second=new AbortController(),joined=combineSignals([first.signal,second.signal]);assert.equal(joined.aborted,false);second.abort('page left');assert.equal(joined.aborted,true);assert.equal(joined.reason,'page left');const already=combineSignals([second.signal,first.signal]);assert.equal(already.aborted,true);assert.equal(already.reason,'page left');}finally{Object.defineProperty(AbortSignal,'any',{value:native,configurable:true});}
});

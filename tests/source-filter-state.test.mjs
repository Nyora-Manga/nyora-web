import test from 'node:test';
import assert from 'node:assert/strict';
import {toWireFilters} from '../web/desktop/source-filter-state.js';

test('sorting during a genre outage retains existing include/exclude filters', () => {
  const options={tags:[],tagsUnavailable:true,multipleTags:true,tagsExclusion:true,filters:[{name:'Sort',values:['ALPHABETICAL']}]};
  const draft={Tags:['action'],'Excluded tags':['drama'],Sort:'ALPHABETICAL'};
  assert.deepEqual(toWireFilters(draft,options),[
    {name:'Tags',type:'text',value:'action'},
    {name:'Excluded tags',type:'text',value:'drama'},
    {name:'Sort',type:'text',value:'ALPHABETICAL'},
  ]);
  assert.deepEqual(toWireFilters(draft,{...options,tagsUnavailable:false}),[{name:'Sort',type:'text',value:'ALPHABETICAL'}]);
});

import {createMachine} from 'xstate';
import type {Signal} from '@tommy/contracts';
import {assign} from 'xstate';
export const candidateMachine=createMachine({
  types:{} as {context:{signal:Signal|null};events:{type:'index';signal:Signal}|{type:'gap'|'used'}},
  context:{signal:null},initial:'Idle',states:{
    Idle:{on:{index:{target:'Validating',actions:assign({signal:({event})=>event.signal})}}},
    Validating:{on:{index:{actions:assign({signal:({event})=>event.signal})},gap:'Idle',used:'Idle'}},
  }});
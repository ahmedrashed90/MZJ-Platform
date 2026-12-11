import { AsyncLocalStorage } from 'node:async_hooks';
/** Limits only scheduled ad reads; ordinary API requests retain their original timeout. */
const deadline=new AsyncLocalStorage<number>();
export function withAdSyncDeadline<T>(ms:number,run:()=>Promise<T>){return deadline.run(Date.now()+ms,run);}
export function adSyncTimeout(normal:number){const until=deadline.getStore();if(until===undefined)return normal;const remaining=until-Date.now();if(remaining<=0)throw new Error('Ad catalog sync deadline reached');return Math.max(1,Math.min(normal,remaining));}

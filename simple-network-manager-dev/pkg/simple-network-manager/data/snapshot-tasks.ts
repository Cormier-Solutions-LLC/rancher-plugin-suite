// Background tasks from the snapshot service (Common.UI 0.5.0). Bulk snapshot deletion
// starts a task on the server and returns it at once; these helpers read its progress.
import {managerFetch} from '../../../../live-management/manager-api.mjs';
import { ref } from 'vue';
const fetch=(url:string, options?:RequestInit)=>managerFetch('network-manager',url,options);
export interface TaskInfo { id:string; label:string; status:'queued'|'running'|'succeeded'|'failed'|'cancelled'; total:number; done:number; failed:number; createdAt:string; finishedAt?:string; error?:string; owner?:string }
export const TASK_RETENTION_DAYS=30;
/** The task whose progress dialog is open, and a request to open the Tasks page. */
export const openTask=ref<TaskInfo|null>(null);
export const tasksRequested=ref(0);
export const isTask=(value:any):value is TaskInfo=>!!value&&typeof value.id==='string'&&typeof value.status==='string'&&typeof value.total==='number';
export const finished=(task:TaskInfo)=>['succeeded','failed','cancelled'].includes(task.status);
async function json(response:Response,fallback:string){const body=await response.json().catch(()=>({}));if(!response.ok)throw new Error(body.error||fallback);return body;}
export async function loadTask(id:string):Promise<TaskInfo>{return json(await fetch(`/api/snapshot-tasks/${encodeURIComponent(id)}`),'Task could not be read.');}
export async function loadTaskPage(query:{page:number;pageSize:number;filter:string;sort:string}){const params=new URLSearchParams({page:String(query.page),pageSize:String(query.pageSize),filter:query.filter,sort:query.sort});return json(await fetch(`/api/snapshot-tasks?${params}`),'Tasks could not be read.');}
export async function taskSettings():Promise<{retentionDays:number}>{return json(await fetch('/api/snapshot-tasks/settings'),'Task settings could not be read.');}
export async function saveTaskSettings(retentionDays:number):Promise<{retentionDays:number}>{return json(await fetch('/api/snapshot-tasks/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({retentionDays})}),'Task retention was not saved.');}
/** Calls `done` once the task finishes, even when its dialog was closed. */
export function whenFinished(task:TaskInfo,done:()=>void){const timer=setInterval(()=>{loadTask(task.id).then(next=>{if(finished(next)){clearInterval(timer);done();}},()=>{});},1000);setTimeout(()=>clearInterval(timer),600000);}

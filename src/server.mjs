import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {loadConfig} from './config.mjs';
import {Broker} from './broker.mjs';
let config;
try {config=loadConfig();}
catch(error){console.error(`codex-dsh-bridge: ${error.message}`);process.exit(1);}
const broker=new Broker(config);
const server=new McpServer({name:'codex-dsh-bridge',version:'0.1.0'});
const register=(name,description,inputSchema,handler)=>server.registerTool(name,{description,inputSchema},async input=>{
  try {const result=await handler(input);return {content:[{type:'text',text:JSON.stringify(result)}]};}
  catch(e){return {isError:true,content:[{type:'text',text:String(e.message??e)}]};}
});
register('dsh_doctor','Inspect local DSH collaboration setup and configured model names. Does not make a model request.',{},()=>broker.doctor());
register('dsh_recommend_model','Recommend an existing model by task category and independently reviewed results. No model call. Child recommendations only include actual allowlisted child tools.',{
  taskType:z.string().min(1),role:z.enum(['root','child']).default('root'),
  avoidRoutes:z.array(z.object({provider:z.string(),model:z.string()})).default([])
},x=>broker.recommend(x));
register('dsh_record_feedback','Record coordinator independent verification with an evidence file after a task settles. Runtime completion alone is not a quality pass. Exactly one review per task.',{
  taskId:z.string(),verdict:z.enum(['pass','rework','fail','not-run']),
  failureClass:z.enum(['none','quality','transport','budget','environment']).default('none'),
  evidenceFile:z.string(),note:z.string().max(1000).default('')
},x=>broker.feedback(x));
register('dsh_start_task','Delegate an authorized task to a NEW DSH SDK session. DSH can use its native subagent tools; request them explicitly when useful. Returns immediately. Read-only by default; workspace-write only for authorized edits in an isolated/shared-ownership workspace. Existing desktop sessions are untouched. Work is billed to the selected existing DSH provider.',{
  title:z.string().min(1).max(100),prompt:z.string().min(1).max(100000),cwd:z.string(),
  provider:z.string().optional(),model:z.string().optional(),taskType:z.string().min(1).optional(),permissionMode:z.enum(['read-only','workspace-write']).default('read-only'),
  timeoutSeconds:z.number().int().min(30).max(7200).default(1200),idempotencyKey:z.string().optional()
},input=>broker.start(input));
register('dsh_task_status','Get a delegated task status, root answer, child agents and final reasons. Only completed means a successful SDK tree settlement; turn/end alone is not completion.',{taskId:z.string()},x=>broker.get(x.taskId));
register('dsh_wait_task','Wait up to 50 seconds for DSH and managed child agents, then return current state. Repeat if still running; avoid rapid polling.',{taskId:z.string(),seconds:z.number().int().min(1).max(50).default(30)},x=>broker.wait(x.taskId,x.seconds));
register('dsh_send_message','Append steering to a RUNNING task created by this bridge. Cannot send to unrelated desktop conversations.',{taskId:z.string(),text:z.string().min(1).max(100000)},x=>broker.send(x.taskId,x.text));
register('dsh_cancel_task','Stop only the private SDK runtime owned by this delegated task. Existing desktop DSH and other jobs are unaffected.',{taskId:z.string()},x=>broker.cancel(x.taskId));
register('dsh_list_tasks','List recent collaboration task identifiers and status saved by this bridge.',{},()=>broker.list());
const transport=new StdioServerTransport();
let closing=false;
async function close(){if(closing)return;closing=true;await broker.close();await server.close();}
process.stdin.once('end',()=>{void close();});
process.once('SIGINT',()=>{void close();});process.once('SIGTERM',()=>{void close();});
await server.connect(transport);

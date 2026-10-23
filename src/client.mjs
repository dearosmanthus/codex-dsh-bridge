import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

// CLI fallback for a Codex turn whose MCP tool catalogue predates installation.
const [action,arg,role]=process.argv.slice(2);
const usage='Usage: client.mjs doctor | plan TASK_TYPE [root|child] | feedback REVIEW_JSON_FILE | status TASK_ID | run REQUEST_JSON_FILE';
if(!['run','status','doctor','plan','feedback'].includes(action))throw Error(usage);
const client=new Client({name:'codex-dsh-cli',version:'0.1.0'});
// Pass the selected config through to the MCP server; the SDK transport does
// not inherit the parent environment by default.
const env=Object.fromEntries(Object.entries(process.env).filter(([,value])=>typeof value==='string'));
const transport=new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('./server.mjs',import.meta.url))],stderr:'pipe',env});
transport.stderr?.on('data',chunk=>process.stderr.write(chunk));
async function call(name,args={}){
 const result=await client.callTool({name,arguments:args},undefined,{timeout:70000});
 if(result.isError)throw Error(result.content[0].text);
 return JSON.parse(result.content[0].text);
}
try{
 await client.connect(transport);
 if(action==='doctor') {
  const report=await call('dsh_doctor');
  console.log(JSON.stringify(report,null,2));
  if(report.ok===false)process.exitCode=1;
 }
 else if(action==='plan') console.log(JSON.stringify(await call('dsh_recommend_model',{taskType:arg,role:role??'root'}),null,2));
 else if(action==='feedback') console.log(JSON.stringify(await call('dsh_record_feedback',JSON.parse(fs.readFileSync(arg,'utf8'))),null,2));
 else if(action==='status') console.log(JSON.stringify(await call('dsh_task_status',{taskId:arg}),null,2));
 else{
  let task=await call('dsh_start_task',JSON.parse(fs.readFileSync(arg,'utf8')));
  console.log(JSON.stringify({taskId:task.taskId,status:task.status,provider:task.provider,model:task.model,taskType:task.taskType}));
  while(['starting','running','cancelling'].includes(task.status)){
   task=await call('dsh_wait_task',{taskId:task.taskId,seconds:30});
   console.log(JSON.stringify({taskId:task.taskId,status:task.status,children:Object.values(task.children).map(c=>({id:c.childSessionId,status:c.status})),error:task.error}));
  }
  console.log(JSON.stringify({taskId:task.taskId,status:task.status,taskType:task.taskType,routing:task.routing,runtimeExit:task.runtimeExit,error:task.error,resultFile:task.resultFile},null,2));
  if(task.status!=='completed')process.exitCode=1;
 }
}catch(error){
 console.error(`codex-dsh-bridge: ${error.message??error}`);
 process.exitCode=1;
}finally{await client.close().catch(()=>{});}

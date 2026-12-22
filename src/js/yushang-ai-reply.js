/* Chat Completions only. Return public answer text/tool calls or a fixed diagnostic.
   Never forward reasoning, raw provider errors, refusal text or a partial tool call. */
const YUSHANG_AI_ISSUES={
  empty:['模型未返回正文或工具调用','请先测试模型连接；持续为空时请检查服务商的请求记录。'],
  limit:['模型服务报告长度截断，未取得完整回答','桌面端未设置输出上限。请检查服务商的默认输出额度和模型上下文长度。'],
  reasoningLimit:['模型服务报告长度截断，只有推理、没有正文','桌面端未设置输出上限。请检查服务商的输出额度，或降低思考深度。'],
  reasoning:['模型只返回了推理，没有正文','请检查模型的思考模式，或改用能返回最终正文的模型。'],
  filtered:['模型服务没有提供可用回答（内容过滤）','请查看服务商的内容提示，调整问题后再试。'],
  refusal:['模型明确未作答','请调整问题或检查所选模型的适用范围。'],
  shape:['模型响应不是可识别的对话结果','请确认模型地址和协议支持 Chat Completions。'],
  provider:['模型服务返回错误，未提供正文','请检查模型服务商的请求记录、可用额度和模型权限。'],
  tools:['工具调用不完整或与当前步骤不匹配','请使用支持标准工具调用的对话模型。'],
  json:['模型未返回可解析的研报数据','请使用支持结构化输出的模型。'],
  config:['模型设置已更改或不可用','请确认模型设置后重新开始。'],
};

export function yushangChatReply(yushangData,yushangAllowTools=false){
  function yushangFail(yushangKind){
    throw Object.assign(new Error(YUSHANG_AI_ISSUES[yushangKind][0]),{yushangKind});
  }
  if(yushangData?.error)yushangFail('provider');
  const yushangChoice=yushangData?.choices?.[0];
  const yushangFinish=yushangChoice?.finish_reason;
  const yushangMessage=yushangChoice?.message;
  if(yushangFinish==='content_filter')yushangFail('filtered');
  if(!yushangMessage||typeof yushangMessage!=='object'||Array.isArray(yushangMessage))yushangFail('shape');
  if(yushangMessage.refusal)yushangFail('refusal');
  const yushangContent=yushangMessage.content;
  const yushangParts=Array.isArray(yushangContent)?yushangContent:[];
  if(yushangParts.some(yushangPart=>yushangPart?.type==='refusal'))yushangFail('refusal');
  const yushangText=typeof yushangContent==='string'?yushangContent:yushangParts.map(yushangPart=>{
    if(typeof yushangPart==='string')return yushangPart;
    if(!['text','output_text'].includes(yushangPart?.type))return '';
    return typeof yushangPart.text==='string'?yushangPart.text:'';
  }).join('');
  const yushangHasText=!!yushangText.trim();
  const yushangThinking=!yushangHasText&&!!(yushangMessage.reasoning_content||yushangMessage.reasoning||
    yushangData.usage?.completion_tokens_details?.reasoning_tokens>0||
    yushangParts.some(yushangPart=>['thinking','reasoning','reasoning_text'].includes(yushangPart?.type)));
  if(['length','max_tokens','max_output_tokens'].includes(yushangFinish))yushangFail(yushangThinking?'reasoningLimit':'limit');
  if(yushangFinish!=null&&!['stop','tool_calls','function_call','end_turn'].includes(yushangFinish))yushangFail('shape');
  const yushangCalls=yushangMessage.tool_calls??[];
  if(!Array.isArray(yushangCalls)||yushangMessage.function_call||
     (['tool_calls','function_call'].includes(yushangFinish)&&!yushangCalls.length))yushangFail('tools');
  if(yushangCalls.length&&(!yushangAllowTools||yushangCalls.some(yushangCall=>{
    const yushangFunction=yushangCall?.function;
    if(typeof yushangFunction?.name!=='string'||!yushangFunction.name.trim())return true;
    const yushangRaw=yushangFunction.arguments;
    if(yushangRaw==null||yushangRaw==='')return false;
    if(typeof yushangRaw!=='string')return true;
    try{
      const yushangArgs=JSON.parse(yushangRaw);
      return !yushangArgs||typeof yushangArgs!=='object'||Array.isArray(yushangArgs);
    }catch{return true;}
  })))yushangFail('tools');
  if(!yushangHasText&&!yushangCalls.length){
    if(yushangThinking)yushangFail('reasoning');
    if(yushangContent!=null&&typeof yushangContent!=='string'&&(!Array.isArray(yushangContent)||yushangParts.some(
      yushangPart=>typeof yushangPart!=='string'&&(!['text','output_text'].includes(yushangPart?.type)||typeof yushangPart.text!=='string')
    )))yushangFail('shape');
    yushangFail('empty');
  }
  return {content:yushangHasText?yushangText:'',tool_calls:yushangCalls};
}

export function yushangResearchFailure(yushangStep,yushangKind,yushangHttp,yushangAttempts){
  let [yushangWhy,yushangNext]=YUSHANG_AI_ISSUES[yushangKind]||['模型连接失败','请检查模型地址和网络，再测试连接。'];
  if(yushangKind==='timeout'){
    yushangWhy='模型响应超时';yushangNext='请检查服务商响应时间或稍后再试。';
  }else if(Number.isInteger(yushangHttp)&&yushangHttp>=400&&yushangHttp<=599){
    yushangWhy='模型请求失败 · HTTP '+yushangHttp;
    if([401,403].includes(yushangHttp))yushangNext='请检查模型密钥和访问权限。';
    else if(yushangHttp===402)yushangNext='请核对模型服务的可用余额。';
    else if(yushangHttp===429||yushangHttp>=500)yushangNext='模型服务暂时受限或不可用，请稍后再试。';
    else yushangNext='请检查模型地址、请求参数与模型的兼容性。';
  }
  const yushangCount=yushangAttempts>1?'（该步骤共请求 '+yushangAttempts+' 次）':'';
  return Object.assign(new Error(yushangStep+'：'+yushangWhy+yushangCount),{
    yushangStep,yushangWhy:yushangWhy+yushangCount,yushangNext,
  });
}

function yushangCancelled(){ return Object.assign(new Error('aborted'),{name:'AbortError'}); }
function yushangPause(yushangMs,yushangSignal){
  return new Promise((yushangResolve,yushangReject)=>{
    if(yushangSignal?.aborted){yushangReject(yushangCancelled());return;}
    const yushangAbort=()=>{clearTimeout(yushangTimer);yushangReject(yushangCancelled());};
    const yushangTimer=setTimeout(()=>{
      yushangSignal?.removeEventListener('abort',yushangAbort);yushangResolve();
    },yushangMs);
    yushangSignal?.addEventListener('abort',yushangAbort,{once:true});
  });
}

/* Retry transient failures within one step. The provider controls response length;
   never replay a truncated request with the same settings. */
export async function yushangResearchChat(yushangDeps,yushangArgs,yushangStatus,yushangStep,{yushangWait=yushangPause,yushangParse}={}){
  const yushangSignal=yushangArgs.signal;
  const yushangConfig=yushangDeps.yushangAiConfig?.();
  let yushangRequest=yushangArgs,yushangReformatted=false;
  for(let yushangAttempt=1;yushangAttempt<=3;yushangAttempt++){
    if(yushangSignal?.aborted)throw yushangCancelled();
    if(!yushangDeps.yushangAiReady?.()||yushangConfig!==yushangDeps.yushangAiConfig?.())
      throw yushangResearchFailure(yushangStep,'config',null,yushangAttempt-1);
    const yushangReply=await yushangDeps.yushangAiChat(yushangRequest)||{};
    if(yushangSignal?.aborted||yushangReply.aborted)throw yushangCancelled();
    const yushangError=yushangReply.err||yushangReply.streamErr;
    if(!yushangError&&(yushangReply.text?.trim()||yushangReply.toolCalls?.length)){
      if(!yushangParse)return yushangReply;
      try{return {json:yushangParse(yushangReply.text)};}
      catch{
        // One syntax retry within the same attempt count. Never echo invalid content.
        if(yushangReformatted||yushangAttempt===3)
          throw yushangResearchFailure(yushangStep,'json',null,yushangAttempt);
        yushangReformatted=true;
        const yushangMessages=yushangArgs.messages.slice();
        const yushangLast=yushangMessages.pop();
        yushangMessages.push({...yushangLast,content:yushangLast.content+'\n\n请只输出任务规定的 JSON 对象本身，不加解释。'});
        yushangRequest={...yushangArgs,messages:yushangMessages};
        yushangStatus?.(yushangStep+'：返回格式不完整，重新请求本步骤…');
        continue;
      }
    }
    const yushangKind=yushangReply.yushangKind||(yushangError?'network':'empty');
    const yushangHttp=yushangReply.status;
    const yushangFailure=yushangResearchFailure(yushangStep,yushangKind,yushangHttp,yushangAttempt);
    const yushangRetryable=yushangHttp?[408,429].includes(yushangHttp)||yushangHttp>=500:
      ['network','timeout','empty'].includes(yushangKind);
    if(yushangAttempt===3||!yushangRetryable)throw yushangFailure;
    const yushangHint=yushangKind==='empty'?'没有正文':yushangKind==='timeout'?'响应超时':'服务暂时不可用';
    yushangStatus?.(yushangStep+'：'+yushangHint+'，准备第 '+(yushangAttempt+1)+' 次请求…');
    await yushangWait(yushangAttempt===1?1500:4000,yushangSignal);
  }
}

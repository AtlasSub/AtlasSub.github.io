export const urls = {
  modelScopeCat:'https://api-inference.modelscope.cn/v1/models', modelScopeChat:'https://api-inference.modelscope.cn/v1/chat/completions',
  pollCat:'https://gen.pollinations.ai/text/models', pollKey:'https://gen.pollinations.ai/account/key', pollChat:'https://gen.pollinations.ai/v1/chat/completions',
  ovhModels:'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models', ovhCat:'https://catalog.endpoints.ai.ovh.net/rest/v1/models_v2', ovhChat:'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions',
  classicCat:'https://text.pollinations.ai/models', classicChat:'https://text.pollinations.ai/openai'
};
export const safeKey = { valid:true, type:'secret', questPollenOnly:true, byopApp:null, permissions:{ models:null, account:null } };
export function catalogs(models) {
  const p = name => ({ name, category:'text', community:false, paid_only:false, input_modalities:['text'], output_modalities:['text'], supported_endpoints:['/v1/chat/completions'] });
  return {
    [urls.modelScopeCat]: {data:models.modelscope.map(id=>({id, owned_by:'system'}))},
    [urls.pollCat]: [...models.pollinations.map(p), {...p('paid/Flash'), paid_only:true},{...p('someone/community'), community:true},{...p('unknown/MissingFlag'), paid_only:undefined}, p('openai/Current:tool')],
    [urls.ovhModels]: {data:[...models.ovh.map(id=>({id,max_completion_tokens:100})),{id:'PaidOnly',max_completion_tokens:100}]},
    [urls.ovhCat]: [...models.ovh.map(id=>({id, available:true, category:'Reasoning LLM', metadata:{usage_information:{rate_limit:{rate_limit_api_anonymous:[{rate_limit_unit:'req/m',rate_limit_value:2}]}}}})),{id:'PaidOnly',available:true, category:'Reasoning LLM'}],
    [urls.classicCat]: [{name:models.classic[0],tier:'anonymous',community:false,output_modalities:['text']}]
  };
}

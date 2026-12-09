// 중계 실패 안내(외부 검토 12-09 6번): 원시 JSON·환경변수 이름이 hong 글에 나오지 않고 원인이 한 줄로 나오는지
const fs=require('fs'),path=require('path'),vm=require('vm');
const src=fs.readFileSync(path.join(__dirname,'../../pc/중계.cjs'),'utf8');
const pick=n=>{const i=src.indexOf('function '+n+'(');if(i<0)throw new Error('없음 '+n);let d=0,j=src.indexOf('{',i);for(let k=j;k<src.length;k++){if(src[k]==='{')d++;else if(src[k]==='}'&&!--d)return src.slice(i,k+1);}};
const ctx={conf:{timeoutMin:90}};vm.createContext(ctx);vm.runInContext(['failText','failCause','maskTail'].map(pick).join('\n'),ctx);
let pass=0,fail=0;const ok=(c,n,x)=>{if(c){pass++;console.log('PASS',n);}else{fail++;console.log('FAIL',n,x||'');}};
const auth=JSON.stringify({type:'system',subtype:'init',cwd:'C:\\x'})+'\n'+JSON.stringify({type:'assistant',error:'authentication_failed'})+'\n'+JSON.stringify({type:'result',is_error:true,result:'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs'});
const c=ctx.failCause(auth,1),t=ctx.maskTail(auth);
ok(/로그인이 만료/.test(c),'인증 만료 → 로그인 안내',c);
ok(!/CLAUDE_CODE_OAUTH_TOKEN/.test(c+t),'환경변수 이름 가림',t);
ok(!/[{]"type"/.test(t),'원시 JSON 없음',t);
ok(/사용량 한도/.test(ctx.failCause('Error: usage limit reached',1)),'한도');
ok(/네트워크/.test(ctx.failCause('fetch failed ECONNRESET',1)),'네트워크');
ok(/90분/.test(ctx.failCause('[중계] 시간 초과로 중단',1)),'시간 초과');
ok(/종료 코드 3/.test(ctx.failCause('something odd',3)),'모름 → 종료 코드');
ok(ctx.maskTail('key sk-ant-abcdefghijklmnopqrstuvwxyz0123').indexOf('sk-ant-abc')<0,'키 모양 가림');
console.log('합계 PASS',pass,'FAIL',fail);process.exit(fail?1:0);

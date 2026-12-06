export const ADMIN_SCRIPT = String.raw`
var TABS=[['overview','站点概况'],['traffic','访问统计'],['links','友链申请'],['guestbook','留言管理'],['auth-events','登录与注册']];
var TOKEN_KEY='refined-x_admin_token',token='',current='overview',generation=0,data={},busy=false,ownerSession;
var panel=document.getElementById('panel'),statusEl=document.getElementById('status'),login=document.getElementById('login'),shell=document.getElementById('shell'),tokenInput=document.getElementById('token');
try{token=localStorage.getItem(TOKEN_KEY)||''}catch(e){}
function store(){try{if(token)localStorage.setItem(TOKEN_KEY,token);else localStorage.removeItem(TOKEN_KEY)}catch(e){}}
function el(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n}
function clear(n){n.replaceChildren()}
function button(text,fn,cls){var b=el('button',cls,text);b.type='button';b.onclick=fn;return b}
function note(text,cls){return el('p',cls||'muted',text)}
function number(n){return Number(n||0).toLocaleString('zh-CN')}
function time(t){return t?String(t).replace('T',' ').replace(/Z$/, '')+' UTC':'—'}
function setStatus(t,error){statusEl.textContent=t;statusEl.className=error?'error':'muted'}
function showLogin(message){generation++;token='';store();login.hidden=false;shell.hidden=true;tokenInput.value='';document.getElementById('login-error').textContent=message||'';tokenInput.focus()}
async function api(path,options){var auth=token,r;try{r=await fetch('/api/admin/'+path,Object.assign({},options,{headers:Object.assign({'authorization':'Bearer '+auth},options&&options.headers)}))}catch(e){throw new Error('网络连接失败，请检查网络后重试。')}if(!r.ok){if(r.status===401&&auth===token)showLogin('口令错误或登录已失效，请重新登录。');throw new Error(r.status===401?'口令错误或登录已失效':r.status>=500?'服务暂时不可用，请稍后重试。':'请求失败（HTTP '+r.status+'）')}return r.json()}
function nav(){var n=document.getElementById('tabs');clear(n);TABS.forEach(function(t){var b=button(t[1],function(){current=t[0];render()});if(current===t[0])b.setAttribute('aria-current','page');n.appendChild(b)});document.getElementById('title').textContent=TABS.find(function(t){return t[0]===current})[1]}
async function render(){var id=++generation;nav();clear(panel);panel.setAttribute('aria-busy','true');panel.appendChild(note('正在加载…','empty'));setStatus('加载中…');try{var routes=current==='overview'?['overview','daily','pages','links','guestbook']:current==='traffic'?['daily','pages']:[current];var values=await Promise.all(routes.map(function(r){return api(r)}));if(id!==generation)return;routes.forEach(function(r,i){data[r]=values[i]});clear(panel);draw();setStatus('最后更新 '+new Date().toLocaleTimeString('zh-CN'));}catch(e){if(id!==generation)return;clear(panel);panel.appendChild(note('暂时无法加载数据。请检查网络后重试。','empty'));panel.appendChild(button('重新加载',render));setStatus(e.message,true)}finally{if(id===generation)panel.setAttribute('aria-busy','false')}}
function section(title,target){var s=el('section','box');var h=el('div','section-head');h.appendChild(el('h2',null,title));if(target)h.appendChild(button('查看全部 →',function(){current=target;render()},'quiet'));s.appendChild(h);panel.appendChild(s);return s}
function table(headers,rows){var wrap=el('div','table-wrap'),t=el('table'),head=el('thead'),tr=el('tr');headers.forEach(function(h){var th=el('th',null,h);th.scope='col';tr.appendChild(th)});head.appendChild(tr);t.appendChild(head);var body=el('tbody');rows.forEach(function(row){var r=el('tr');row.forEach(function(c){r.appendChild(el('td',null,c))});body.appendChild(r)});t.appendChild(body);wrap.appendChild(t);return wrap}
function svgEl(tag,attrs,text){var n=document.createElementNS('http://www.w3.org/2000/svg',tag);Object.keys(attrs||{}).forEach(function(k){n.setAttribute(k,String(attrs[k]))});if(text!=null)n.textContent=String(text);return n}
function chart(s){
var days=data.daily.days,metrics=[['views','浏览（PV）','#538a78'],['likes','点赞','#688abe'],['messages','留言及回复','#a084b6'],['links','友链申请','#bc955b']],chosen='views',view='bar',active=0;
s.className+=' chart-card';var head=s.children[0],intro=el('div','chart-intro'),tools=el('div','chart-controls'),select=el('select','chart-select'),views=el('div','chart-views'),plot=el('div','trend'),footer=el('div','chart-footer'),summary=el('strong'),range=el('span'),tip=el('div','chart-tip'),tipDate=el('div','chart-tip-date'),tipRow=el('div','chart-tip-row'),swatch=el('span','chart-swatch'),tipName=el('span'),tipValue=el('strong');
intro.appendChild(note('近 30 天的每日活动 · UTC 日期','muted'));s.appendChild(intro);select.setAttribute('aria-label','图表统计指标');metrics.forEach(function(m){var o=el('option',null,m[1]);o.value=m[0];select.appendChild(o)});select.onchange=function(){chosen=select.value;drawChart()};tools.appendChild(select);views.setAttribute('role','group');views.setAttribute('aria-label','图表视图');[['bar','柱状图'],['area','趋势图']].forEach(function(v){var b=button(v[1],function(){view=v[0];drawChart()});b.setAttribute('data-view',v[0]);views.appendChild(b)});tools.appendChild(views);head.appendChild(tools);s.appendChild(plot);summary.className='chart-total';footer.appendChild(summary);footer.appendChild(range);s.appendChild(footer);s.appendChild(note('PV 不是独立访客 · Tab 进入图表，← → 切换日期，Esc 关闭提示','chart-help'));
tip.id='chart-tooltip-'+current;tip.hidden=true;tip.setAttribute('role','status');tip.setAttribute('aria-live','polite');tip.appendChild(tipDate);tipRow.appendChild(swatch);tipRow.appendChild(tipName);tipRow.appendChild(tipValue);tip.appendChild(tipRow);
function drawChart(){clear(plot);tip.hidden=true;views.querySelectorAll('button').forEach(function(b){b.setAttribute('aria-pressed',String(b.getAttribute('data-view')===view))});var metric=metrics.find(function(m){return m[0]===chosen}),sum=days.reduce(function(n,d){return n+Number(d[chosen]||0)},0),max=Math.max(1,...days.map(function(d){return Number(d[chosen]||0)})),ceiling=Math.ceil(max/4)*4,width=Math.max(280,plot.clientWidth||720),left=48,right=width-12,bottom=214,step=(right-left)/Math.max(1,days.length),targets=[];
summary.textContent=metric[1]+' · 合计 '+number(sum)+(sum?'':' · 暂无记录');range.textContent=days.length?days[0].day+' — '+days[days.length-1].day:'暂无每日数据';plot.setAttribute('data-view',view);var svg=svgEl('svg',{viewBox:'0 0 '+width+' 260',role:'group','aria-label':metric[1]+'每日'+(view==='bar'?'柱状图':'趋势图')+'（UTC）'});for(var i=0;i<=4;i++){var y=22+i*48;svg.appendChild(svgEl('line',{x1:left,y1:y,x2:right,y2:y,stroke:'#e9edef'}));svg.appendChild(svgEl('text',{x:left-10,y:y+4,'text-anchor':'end',fill:'#84908e','font-size':11},number(ceiling*(4-i)/4)))}
var points=days.map(function(d,i){return [left+(i+.5)*step,bottom-Number(d[chosen]||0)/ceiling*192]});if(points.length){var line='M '+points.map(function(p){return p.join(',')}).join(' L ');if(view==='area'){svg.appendChild(svgEl('path',{d:line+' L '+points[points.length-1][0]+','+bottom+' L '+points[0][0]+','+bottom+' Z',fill:metric[2],'fill-opacity':.12}));svg.appendChild(svgEl('path',{d:line,fill:'none',stroke:metric[2],'stroke-width':2.5,'stroke-linejoin':'round','stroke-linecap':'round'}))}else points.forEach(function(p){var h=bottom-p[1],w=Math.min(24,step*.65),r=Math.min(4,h/2,w/2),x=p[0]-w/2;svg.appendChild(svgEl('path',{d:h?'M '+x+','+bottom+' V '+(p[1]+r)+' Q '+x+','+p[1]+' '+(x+r)+','+p[1]+' H '+(x+w-r)+' Q '+(x+w)+','+p[1]+' '+(x+w)+','+(p[1]+r)+' V '+bottom+' Z':'M '+x+','+bottom+' h '+w,fill:metric[2],stroke:metric[2],'stroke-width':h?0:1,'fill-opacity':.85}))});
var highlight=svgEl('rect',{x:left,y:22,width:step,height:192,rx:4,fill:metric[2],'fill-opacity':.09,visibility:'hidden'}),dot=svgEl('circle',{r:4,fill:metric[2],stroke:'white','stroke-width':2,visibility:'hidden'});svg.appendChild(highlight);svg.appendChild(dot);
function hide(){tip.hidden=true;highlight.setAttribute('visibility','hidden');dot.setAttribute('visibility','hidden')}
function show(i){active=i;targets.forEach(function(t,j){t.setAttribute('tabindex',j===i?0:-1)});var d=days[i],p=points[i];tipDate.textContent=d.day+' UTC';tipName.textContent=metric[1];tipValue.textContent=number(d[chosen]);swatch.style.background=metric[2];tip.hidden=false;highlight.setAttribute('x',left+i*step);highlight.setAttribute('visibility','visible');dot.setAttribute('cx',p[0]);dot.setAttribute('cy',p[1]);dot.setAttribute('visibility',view==='area'?'visible':'hidden');var bounds=plot.getBoundingClientRect(),tx=p[0]/width*bounds.width,ty=p[1]/260*bounds.height,tw=tip.offsetWidth||190,th=tip.offsetHeight||76;tip.style.left=Math.max(8,Math.min(bounds.width-tw-8,tx+14))+'px';tip.style.top=Math.max(8,Math.min(bounds.height-th-8,ty-th-14))+'px'}
days.forEach(function(d,i){var target=svgEl('rect',{x:left+i*step,y:14,width:step,height:208,fill:'transparent',tabindex:i===active?0:-1,role:'img','aria-label':d.day+' UTC · '+metric[1]+' '+number(d[chosen]),'aria-describedby':tip.id});target.onpointerenter=target.onfocus=target.onclick=function(){show(i)};target.onblur=hide;target.onkeydown=function(e){var next=i;if(e.key==='Escape'){hide();return}if(e.key==='ArrowRight')next=Math.min(days.length-1,i+1);else if(e.key==='ArrowLeft')next=Math.max(0,i-1);else if(e.key==='Home')next=0;else if(e.key==='End')next=days.length-1;else return;e.preventDefault();targets[next].focus()};targets.push(target);svg.appendChild(target)});plot.onpointerleave=hide;var ticks=width<440?[0,days.length-1]:[0,Math.floor((days.length-1)/3),Math.floor((days.length-1)*2/3),days.length-1];Array.from(new Set(ticks)).forEach(function(i){svg.appendChild(svgEl('text',{x:points[i][0],y:246,'text-anchor':i===0?'start':i===days.length-1?'end':'middle',fill:'#84908e','font-size':11},days[i].day.slice(5).replace('-','/')))})}else plot.appendChild(note('暂无每日数据。','empty'));plot.appendChild(svg);plot.appendChild(tip)}
drawChart();if(typeof ResizeObserver!=='undefined'){var observer=new ResizeObserver(function(){if(!s.isConnected){observer.disconnect();return}drawChart()});observer.observe(plot)}
}
function overview(){var o=data.overview,days=data.daily.days,cards=el('div','cards');[['累计浏览（PV）',o.views],['今日浏览（UTC）',days[days.length-1]?.views||0],['近 30 天浏览',days.reduce(function(n,d){return n+d.views},0)],['待处理友链',o.pendingLinks]].forEach(function(c){var box=el('div','metric');box.appendChild(el('span','muted',c[0]));box.appendChild(el('strong',null,number(c[1])));cards.appendChild(box)});panel.appendChild(cards);panel.appendChild(note('累计点赞 '+number(o.likes)+' · 有记录页面 '+number(o.pages)+' · 留言及回复 '+number(o.guestbook)+' · 友链提交 '+number(o.links)));chart(section('浏览趋势','traffic'));var s=section('热门页面','traffic');s.appendChild(data.pages.pages.length?table(['页面路径','浏览（PV）','点赞'],data.pages.pages.slice(0,5).map(function(p){return[p.path,number(p.views),number(p.likes)]})):note('还没有页面数据。','empty'));s=section('待处理申请','links');var pending=data.links.links.filter(function(l){return l.status==='pending'});pending.slice(0,3).forEach(function(l){var r=el('div','summary');r.appendChild(el('strong',null,l.name));r.appendChild(note(l.domain+' · '+time(l.created_at)));s.appendChild(r)});if(!pending.length)s.appendChild(note(o.pendingLinks?'最近 200 条中没有待处理申请。':'暂无待处理申请。','empty'));s=section('最新留言','guestbook');data.guestbook.messages.slice(0,3).forEach(function(m){var r=el('div','summary');r.appendChild(note((m.parent_id?'回复 #'+m.parent_id:'留言 #'+m.id)+' · '+time(m.created_at)));r.appendChild(el('p','body',m.body));s.appendChild(r)});if(!data.guestbook.messages.length)s.appendChild(note('还没有留言。','empty'))}
function controls(s,placeholder,choices,onchange){var tools=el('div','tools'),label=el('label','search-label',placeholder),input=el('input');input.type='search';input.placeholder=placeholder;label.appendChild(input);tools.appendChild(label);var select=el('select');select.setAttribute('aria-label','筛选或排序');choices.forEach(function(c){var o=el('option',null,c[1]);o.value=c[0];select.appendChild(o)});tools.appendChild(select);s.appendChild(tools);input.oninput=select.onchange=function(){onchange(input.value.trim().toLowerCase(),select.value)};return [input,select]}
function traffic(){chart(section('近 30 天浏览趋势'));var s=section('页面排行榜');s.appendChild(note('最多展示浏览量排名前 200 个页面；浏览为 PV，不是独立访客。'));var list=el('div');controls(s,'搜索页面路径',[['views','按浏览排序'],['likes','按点赞排序']],drawPages);s.appendChild(list);function drawPages(q,sort){clear(list);var rows=data.pages.pages.filter(function(p){return p.path.toLowerCase().includes(q||'')}).slice().sort(function(a,b){return b[sort||'views']-a[sort||'views']});list.appendChild(rows.length?table(['页面路径','浏览（PV）','点赞','最后更新'],rows.map(function(p){return[p.path,number(p.views),number(p.likes),time(p.updated_at)]})):note(data.pages.pages.length?'没有匹配的页面。':'还没有页面数据。','empty'))}drawPages();s=section('每日明细');s.appendChild(note('UTC 日期；浏览从 daily_views 上线后开始记录，其余指标按各记录创建时间统计。'));s.appendChild(table(['日期（UTC）','浏览（PV）','点赞','留言及回复','友链提交'],data.daily.days.slice().reverse().map(function(d){return[d.day,number(d.views),number(d.likes),number(d.messages),number(d.links)]})))}
var labels={pending:'待处理',approved:'已通过',rejected:'已拒绝'};
function safeLink(l){var a=el('span',null,l.name);try{var u=new URL(l.url);if(u.protocol==='https:'||u.protocol==='http:'){a=el('a',null,l.name);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer nofollow'}}catch(e){}return a}
async function mutate(path,payload,card,success){if(busy)return;var id=generation;busy=true;var buttons=card.querySelectorAll('button');buttons.forEach(function(b){b.disabled=true});setStatus('正在处理…');try{await api(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});if(id!==generation)return;success();setStatus('操作成功，正在同步…');await render()}catch(e){if(id===generation)setStatus('操作失败：'+e.message,true)}finally{busy=false;buttons.forEach(function(b){b.disabled=false})}}
function links(){var s=section('友链申请');s.appendChild(note('通过后自动公开并接入前台声纳；访客打开或返回页面时同步。静态 content/links.json 条目独立管理。最近 200 条申请，筛选计数仅针对已加载记录。'));var list=el('div');var controlsEl=controls(s,'搜索站点、域名或描述',[['pending','待处理'],['approved','已通过'],['rejected','已拒绝'],['all','全部']],drawLinks);s.appendChild(list);function drawLinks(q,status){clear(list);var rows=data.links.links.filter(function(l){return(status==='all'||l.status===(status||'pending'))&&[l.name,l.domain,l.description,l.url].join(' ').toLowerCase().includes(q||'')});list.appendChild(note('显示 '+rows.length+' 条 / 已加载 '+data.links.links.length+' 条'));if(!rows.length)list.appendChild(note(data.links.links.length?'没有符合筛选条件的申请。':'还没有友链申请。','empty'));rows.forEach(function(l){var card=el('article','record'),head=el('div','record-head');head.appendChild(safeLink(l));head.appendChild(el('span','tag '+l.status,labels[l.status]||'未知'));card.appendChild(head);card.appendChild(note(l.domain+' · #'+l.id+' · '+time(l.created_at)));card.appendChild(el('p','body',l.description||'暂无描述'));var actions=el('div','actions');[['approved','通过'],['rejected','拒绝'],['pending','设为待处理']].forEach(function(x){if(l.status!==x[0])actions.appendChild(button(x[1],function(){return mutate('links/status',{id:l.id,status:x[0]},card,function(){l.status=x[0]})}))});actions.appendChild(button('删除',function(){if(confirm('永久删除友链申请「'+l.name+'」？此操作无法撤销。'))return mutate('links/delete',{id:l.id},card,function(){})},'danger'));card.appendChild(actions);list.appendChild(card)})}drawLinks('',controlsEl[1].value)}
function guestbook(){var s=section('留言管理');s.appendChild(note('最近 200 条留言及回复。每条都可以回复，前台显示为博主。删除主留言会同时删除其回复和相关点赞，无法撤销。'));var list=el('div');controls(s,'搜索留言正文或编号',[['all','全部'],['root','主留言'],['reply','回复']],drawMessages);s.appendChild(list);function drawMessages(q,filter){clear(list);var rows=data.guestbook.messages.filter(function(m){return(filter!=='root'||!m.parent_id)&&(filter!=='reply'||m.parent_id)&&[m.body,m.id].join(' ').toLowerCase().includes(q||'')});list.appendChild(note('显示 '+rows.length+' 条 / 已加载 '+data.guestbook.messages.length+' 条'));if(!rows.length)list.appendChild(note(data.guestbook.messages.length?'没有匹配的留言。':'还没有留言。','empty'));rows.forEach(function(m){var card=el('article','record');card.appendChild(note((m.parent_id?'回复 #'+m.parent_id+' · #'+m.id:'主留言 #'+m.id)+(m.is_owner?' · 博主':'')+' · '+time(m.created_at)+' · '+number(m.likes)+' 赞'));card.appendChild(el('p','body',m.body));var actions=el('div','actions');var replyBox=el('form','reply-box');replyBox.hidden=true;var replyInput=el('textarea');replyInput.placeholder='以博主身份回复这条留言…';replyInput.setAttribute('aria-label','博主回复 #'+m.id);replyInput.maxLength=500;var sendReply=button('发送回复',function(){var text=replyInput.value.trim();if(!text){setStatus('回复不能为空。',true);return}return mutate('guestbook/reply',{body:text,parent_id:m.id},card,function(){})});replyBox.appendChild(replyInput);replyBox.appendChild(sendReply);replyBox.onsubmit=function(e){e.preventDefault();return sendReply.onclick()};actions.appendChild(button('回复',function(){replyBox.hidden=!replyBox.hidden;if(!replyBox.hidden)replyInput.focus()}));actions.appendChild(button('删除'+(m.parent_id?'回复':'留言'),function(){var text=m.parent_id?'永久删除回复 #'+m.id+' 及其点赞？':'永久删除主留言 #'+m.id+'、全部回复及相关点赞？';if(confirm(text+'此操作无法撤销。'))return mutate('guestbook/delete',{id:m.id},card,function(){})},'danger'));card.appendChild(actions);card.appendChild(replyBox);list.appendChild(card)})}drawMessages()}
function authEvents() {
	var sectionEl = section('留言板账号活动');
	var tools = el('div', 'tools audit-tools');
	var list = el('div');
	var page = data['auth-events'];
	var events = page.events;
	var before = page.nextBefore;
	var viewId = generation;
	var requestId = 0;
	var pending = false;
	var providers = {password:'账号密码', github:'GitHub', qq:'QQ'};
	var reasons = {
		account_exists:'用户名或邮箱已注册', invalid_credentials:'账号或密码错误',
		invalid_email:'邮箱不符合要求', invalid_username:'用户名不符合要求',
		invalid_password:'密码不符合要求', invalid_body:'请求格式有误',
		oauth_cancelled:'访客取消授权', oauth_code_missing:'授权未完成', oauth_failed:'第三方认证失败'
	};
	var action = filter('操作', [['','全部操作'],['register','注册'],['login','登录']]);
	var outcome = filter('结果', [['','全部结果'],['success','成功'],['failed','失败']]);
	var more = button('加载更多', function() { return load(true) });
	sectionEl.appendChild(tools);
	sectionEl.appendChild(list);
	sectionEl.appendChild(more);
	drawEvents();

	function filter(title, options) {
		var label = el('label', 'audit-filter', title);
		var select = el('select');
		options.forEach(function(option) {
			var item = el('option', null, option[1]);
			item.value = option[0];
			select.appendChild(item);
		});
		select.onchange = function() { return load(false) };
		label.appendChild(select);
		tools.appendChild(label);
		return select;
	}

	function drawEvents() {
		clear(list);
		if (!events.length) {
			list.appendChild(note(action.value || outcome.value ? '没有符合筛选条件的记录。' : '还没有登录或注册记录。', 'empty'));
		} else {
			list.appendChild(table(['账号','时间（UTC）','操作','方式','结果','详情'], events.map(function(event) {
				return [
					[event.name, event.email].filter(Boolean).join(' · ') || '—',
					time(event.created_at),
					event.action === 'register' ? '注册' : '登录',
					providers[event.provider] || '—',
					event.outcome === 'success' ? '成功' : '失败',
					event.reason ? reasons[event.reason] || '操作未完成' : '—'
				];
			})));
		}
		more.hidden = before === null;
	}

	async function load(append) {
		if (append && (pending || before === null)) return;
		var id = ++requestId;
		pending = true;
		more.disabled = true;
		list.setAttribute('aria-busy', 'true');
		setStatus('正在加载记录…');
		var query = [];
		if (action.value) query.push('action=' + encodeURIComponent(action.value));
		if (outcome.value) query.push('outcome=' + encodeURIComponent(outcome.value));
		if (append) query.push('before=' + before);
		try {
			var next = await api('auth-events' + (query.length ? '?' + query.join('&') : ''));
			if (id !== requestId || viewId !== generation) return;
			events = append ? events.concat(next.events) : next.events;
			before = next.nextBefore;
			drawEvents();
			setStatus('已加载 ' + number(events.length) + ' 条记录');
		} catch (error) {
			if (id !== requestId || viewId !== generation) return;
			if (!append) {
				clear(list);
				list.appendChild(note('暂时无法加载记录。', 'empty'));
				list.appendChild(button('重新加载', function() { return load(false) }));
				more.hidden = true;
			}
			setStatus(error.message, true);
		} finally {
			if (id === requestId) {
				pending = false;
				more.disabled = false;
				list.setAttribute('aria-busy', 'false');
			}
		}
	}
}
function draw(){if(current==='overview')overview();else if(current==='traffic')traffic();else if(current==='links')links();else if(current==='auth-events')authEvents();else guestbook()}
document.getElementById('login-form').onsubmit=async function(e){e.preventDefault();token=tokenInput.value.trim();if(!token){document.getElementById('login-error').textContent='请输入后台口令。';return}var b=document.getElementById('sign-in');b.disabled=true;document.getElementById('login-error').textContent='正在验证…';var id=++generation;try{await api('guestbook/session',{method:'POST'});if(id!==generation)return;store();tokenInput.value='';login.hidden=true;shell.hidden=false;await render()}catch(e){if(id===generation){document.getElementById('login-error').textContent=e.message;token=''}}finally{b.disabled=false}};
document.getElementById('reload').onclick=render;
document.getElementById('logout').onclick=async function(){var b=document.getElementById('logout');b.disabled=true;try{await ownerSession;if(token)await api('guestbook/session',{method:'DELETE'});showLogin()}catch(e){if(token)setStatus('退出失败：'+e.message,true)}finally{b.disabled=false}};
if(token){ownerSession=api('guestbook/session',{method:'POST'}).catch(function(){});login.hidden=true;shell.hidden=false;render()}else showLogin();
`

export const ADMIN_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>refined-x 后台</title>
<style>
	.chart-card{box-shadow:0 2px 6px #202b3803}.chart-card .section-head{flex-wrap:wrap;align-items:center}.chart-card h2{letter-spacing:-.3px}.chart-controls{display:flex;align-items:center;gap:10px;margin-left:auto}.chart-controls select{font-size:12px;padding:6px 9px;border-radius:8px}.chart-views{display:flex;padding:3px;border:1px solid var(--line);border-radius:9px;background:#f7f8f8;gap:2px}.chart-views button{font-size:12px;border:0;background:transparent;padding:4px 10px;border-radius:6px;color:var(--muted)}.chart-views button[aria-pressed=true]{color:var(--ink);background:white;box-shadow:0 1px 3px #202b3814}.chart-intro p{margin:4px 0 20px}.trend{position:relative;width:100%;min-width:0}.trend svg{display:block;width:100%;height:260px;overflow:visible}.trend rect[tabindex]{cursor:crosshair;outline:none}.trend rect[tabindex]:focus-visible{stroke:var(--accent);stroke-width:1;stroke-dasharray:3 3}.chart-tip{position:absolute;z-index:2;pointer-events:none;width:max-content;max-width:calc(100% - 16px);padding:10px 12px;background:#fffffff5;border:1px solid var(--line);border-radius:9px;font-size:12px;box-shadow:0 4px 16px #202b3812;backdrop-filter:blur(8px)}.chart-tip-date{font-weight:600;margin-bottom:7px}.chart-tip-row{display:flex;align-items:center;gap:8px;color:var(--muted)}.chart-tip-row strong{margin-left:18px;color:var(--ink);font-variant-numeric:tabular-nums;font-family:ui-monospace,monospace}.chart-swatch{width:4px;height:14px;border-radius:2px}.chart-footer{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;border-top:1px solid var(--line);padding-top:16px;margin-top:12px;font-size:12px}.chart-total{font-weight:600}.chart-footer span,.chart-help{color:var(--muted);font-size:11px}.chart-help{margin:6px 0 0}@media(max-width:640px){.chart-controls{margin-left:0;width:100%;justify-content:space-between}.chart-card .section-head{gap:10px}.chart-intro p{margin-top:10px}.chart-card .quiet{margin-left:auto}.chart-footer{align-items:flex-start;flex-direction:column}.chart-help{line-height:1.8}}
:root{color-scheme:light;--ink:#202b38;--muted:#738091;--line:#e5e9ee;--accent:#286451}*{box-sizing:border-box}body{margin:0;background:#f5f6f8;color:var(--ink);font:14px/1.65 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}button,input,select,textarea{font:inherit}button,input,select,textarea{border:1px solid #d7dee5;border-radius:7px;background:white;color:var(--ink);padding:8px 12px;max-width:100%}button{cursor:pointer}button:hover{background:#f1f5f3;border-color:#8aa89c}button:disabled{opacity:.5;cursor:wait}:focus-visible{outline:3px solid #a2c6b8;outline-offset:3px}a{color:var(--accent);text-decoration:none;overflow-wrap:anywhere}a:hover{text-decoration:underline}[hidden]{display:none!important}h1,h2,p{margin:0}h1{font-size:25px;letter-spacing:-.5px}h2{font-size:16px;font-weight:650}p{margin:8px 0}.muted{color:var(--muted);font-size:12px}.error{color:#aa3535;font-size:13px}.login{min-height:100vh;display:grid;place-items:center;padding:24px}.login-card{background:white;border:1px solid var(--line);border-radius:16px;padding:36px;width:min(420px,100%);box-shadow:0 12px 40px #23342808}.eyebrow{color:var(--accent);font-size:11px;letter-spacing:2px;font-weight:700;margin-bottom:12px}.login-card label{display:block;margin-top:24px}.login-card input{width:100%;margin:8px 0 16px}.primary{background:var(--accent);color:white;border-color:var(--accent);width:100%}.primary:hover{background:#205341}.sidebar{position:fixed;inset:0 auto 0 0;width:214px;padding:32px 20px;background:#fff;border-right:1px solid var(--line);display:flex;flex-direction:column}.brand{font-size:20px;font-weight:750;letter-spacing:-.5px}.sidebar nav{display:grid;gap:7px;margin-top:36px}.sidebar nav button{text-align:left;border-color:transparent;background:transparent;padding:11px 14px}.sidebar nav button[aria-current=page]{background:#eaf2ee;color:var(--accent);font-weight:650}.sidebar-footer{margin-top:auto;display:grid;gap:12px}.workspace{margin-left:214px;padding:36px 42px 64px;max-width:1480px}.page-head{display:flex;justify-content:space-between;align-items:center;gap:16px;margin-bottom:24px}.page-head p{margin:4px 0 0}.head-actions{text-align:right;flex-shrink:0}#status{display:block;margin-top:7px;max-width:340px}.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin-bottom:12px}.metric,.box{background:#fff;border:1px solid var(--line);border-radius:12px}.metric{padding:22px}.metric strong{display:block;font-size:30px;font-weight:650;margin-top:8px;font-variant-numeric:tabular-nums}.box{padding:24px;margin-top:20px;min-width:0}.section-head,.record-head{display:flex;justify-content:space-between;align-items:center;gap:12px}.quiet{border:none;color:var(--accent);font-size:12px}.chart{height:148px;display:flex;align-items:flex-end;gap:5px;border-bottom:1px solid var(--line);margin-top:16px}.col{flex:1;min-width:0}.bar{background:#83ae9c;border-radius:3px 3px 0 0;max-width:24px;margin:auto}.axis{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:7px}.table-wrap{overflow-x:auto;margin-top:16px}table{width:100%;border-collapse:collapse;font-size:13px}th{color:var(--muted);font-size:12px;font-weight:500;background:#fafbfc}th,td{text-align:left;border-bottom:1px solid var(--line);padding:12px;vertical-align:top}td:first-child{overflow-wrap:anywhere;min-width:130px}td:not(:first-child){white-space:nowrap;font-variant-numeric:tabular-nums}.tools{display:flex;gap:12px;margin:20px 0;align-items:end}.search-label{flex:1;font-size:12px;color:var(--muted)}.search-label input{display:block;width:100%;margin-top:6px}.record{border-top:1px solid var(--line);padding:20px 0}.record-head a,.record-head>span:first-child{font-weight:650;font-size:16px;min-width:0;overflow-wrap:anywhere}.tag{border-radius:5px;padding:3px 8px;font-size:11px;white-space:nowrap;background:#fff2dc;color:#946119}.tag.approved{background:#eaf3ee;color:#36735a}.tag.rejected{background:#f8ecec;color:#aa5353}.body{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.8}.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}.reply-box{display:grid;gap:8px;margin-top:10px}.reply-box textarea{width:100%;min-height:72px;resize:vertical}.danger{color:#a94e4e;border-color:#ead6d6;font-size:12px}.empty{padding:28px 0;color:var(--muted)}.summary{padding:14px 0;border-top:1px solid var(--line);margin-top:12px}.summary .body{max-height:110px;overflow:auto}
@media(max-width:1000px){.workspace{padding:28px 24px}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:640px){.sidebar{position:static;width:auto;padding:18px 16px;border-right:0;border-bottom:1px solid var(--line)}.sidebar nav{grid-template-columns:repeat(4,minmax(0,1fr));margin-top:16px;gap:2px}.sidebar nav button{padding:9px 2px;text-align:center;font-size:12px}.sidebar-footer{position:absolute;right:16px;top:18px;display:block}.sidebar-footer .muted{display:none}.sidebar-footer a{margin-right:12px;font-size:12px}.sidebar-footer button{font-size:12px;padding:3px 8px}.workspace{margin:0;padding:24px 16px 48px}.page-head{align-items:flex-start}h1{font-size:22px}.box{padding:18px}.metric{padding:16px}.metric strong{font-size:26px}.cards{gap:10px}.head-actions{max-width:150px}#status{font-size:11px}.tools{flex-wrap:wrap}.search-label{flex-basis:100%}.chart{gap:3px}}
	.audit-tools { margin-bottom: 4px; }
	.audit-filter { display: grid; gap: 4px; color: var(--muted); font-size: 12px; }
	.audit-filter select { min-width: 104px; }
	.audit-tools ~ button { margin-top: 16px; }
	@media (max-width: 640px) {
		.sidebar nav { grid-template-columns: repeat(5, minmax(0, 1fr)); }
	}
</style></head><body>
<div id="login" class="login"><form id="login-form" class="login-card"><div class="eyebrow">REFINED-X / CONSOLE</div><h1>欢迎回来</h1><p class="muted">查看站点浏览情况，处理友链申请和留言。</p><label for="token">后台口令</label><input id="token" type="password" autocomplete="current-password" required><button id="sign-in" class="primary" type="submit">登录后台</button><p id="login-error" class="error" role="alert" aria-live="polite"></p><p class="muted">仅限站点管理员 · 请勿在公共设备保存口令</p></form></div>
<div id="shell" hidden><aside class="sidebar"><div class="brand">refined-x<span class="muted"> / 后台</span></div><nav id="tabs" aria-label="后台导航"></nav><div class="sidebar-footer"><span class="muted">站点管理工作台</span><a href="/" target="_blank" rel="noopener">查看站点 ↗</a><button id="logout">退出登录</button></div></aside><main class="workspace"><header class="page-head"><div><div class="eyebrow">SITE MANAGEMENT</div><h1 id="title">站点概况</h1><p class="muted">浏览、连接与交流，一目了然。</p></div><div class="head-actions"><button id="reload">刷新数据</button><span id="status" role="status" aria-live="polite"></span></div></header><div id="panel"></div></main></div>
<noscript>后台需要启用 JavaScript 才能登录和查看数据。</noscript><script>${ADMIN_SCRIPT}</script></body></html>`

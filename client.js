// Settings section for rule-guard: toggle rules, edit rule JSON, test a command, and copy an AI authoring prompt.
window.__ModuleLoader__.load({
  id: '@local/rule-guard',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;
    const ROW = { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 0', borderBottom: '1px solid rgba(128,128,128,0.2)' };
    const TAG = { fontSize: '11px', padding: '2px 8px', borderRadius: '10px', border: '1px solid rgba(128,128,128,0.4)', whiteSpace: 'nowrap' };
    const BTN = { padding: '6px 14px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.4)', background: 'transparent', color: 'inherit', fontSize: '13px', cursor: 'pointer' };
    const INPUT = { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '6px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', color: 'inherit', fontSize: '13px', fontFamily: 'ui-monospace, Consolas, monospace' };
    const H3 = { fontSize: '14px', margin: '20px 0 6px' };
    const ACTION_LABEL = { deny: '直接拒绝', ask: '先问你', allow: '放行' };
    const HINT = '每条规则分三部分：加粗标题 = 这条规则要求 AI 做什么；下面小字 = 什么情况会触发；右侧标签 = 触发后怎么处理。标“直接拒绝”的规则会把命令拦下并把原因回给 AI，由 AI 自己改用合规做法；标“先问你”的才会弹窗询问。勾选“启用”立即生效。';
    const PROMPT = [
      '请阅读本机 ~/.dsh/plugins/rule-guard/docs/AUTHORING.md 和 ~/.dsh/AGENTS.md，把其中可以用命令文本判断的规则写成',
      ' ~/.dsh/rule-guard.rules.json（只输出 JSON，不要解释）。要求：每条含 id/title/description/action/match/reason；',
      'action 只能是 deny 或 ask；match 条件只能使用 AUTHORING.md 里列出的字段；改完提醒我在 设置 → Hook 强制约束 里点“保存规则”。',
    ].join('');

    function RuleGuardSection() {
      const [state, setState] = useState({ rules: [], gates: [], hits: [], errors: [], source: '' });
      const [text, setText] = useState('');
      const [loading, setLoading] = useState(true);
      const [notice, setNotice] = useState('');
      const [command, setCommand] = useState('');
      const [result, setResult] = useState(null);
      const applyState = useCallback(data => {
        setState({ rules: data.rules || [], gates: data.gates || [], hits: data.hits || [], errors: data.errors || [] });
        setText(data.source || '');
        setLoading(false);
      }, []);
      const load = useCallback(() => {
        fetch('/rule-guard/state', { cache: 'no-store' })
          .then(res => { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
          .then(applyState)
          .catch(error => { setNotice('读取失败：' + error.message); setLoading(false); });
      }, [applyState]);
      useEffect(() => { load(); }, [load]);
      const post = useCallback((path, body, done) => {
        setNotice('');
        fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
          .then(res => res.json().then(data => ({ ok: res.ok, data })))
          .then(({ ok, data }) => { if (!ok) throw new Error(data.error || '请求失败'); done(data); })
          .catch(error => setNotice(error.message));
      }, []);

      const toggle = rule => post('/rule-guard/toggle', { id: rule.id, enabled: !rule.enabled }, applyState);
      const saveRules = () => post('/rule-guard/rules', { text }, data => { applyState(data); setNotice('已保存，' + data.rules.length + ' 条规则生效'); });
      const resetRules = () => { if (window.confirm('恢复默认规则？当前规则会被覆盖。')) post('/rule-guard/reset', {}, data => { applyState(data); setNotice('已恢复默认规则'); }); };
      const test = () => post('/rule-guard/test', { command }, data => setResult(data));
      const copyPrompt = () => {
        if (navigator.clipboard) navigator.clipboard.writeText(PROMPT).then(() => setNotice('提示词已复制，粘贴给任意支持读文件的模型即可')).catch(() => setNotice('复制失败，请手动选中下方提示词'));
        else setNotice('浏览器不支持自动复制，请手动选中下方提示词');
      };

      if (loading) return h('p', { style: { fontSize: '13px' } }, '加载中…');
      return h('div', { style: { maxWidth: '780px' } },
        h('p', { style: { fontSize: '13px', lineHeight: 1.6, marginTop: 0 } }, HINT),
        h('div', { style: { fontSize: '12px', lineHeight: 1.8, opacity: 0.8 } },
          '1. 下面规则列表：勾选即启用，取消即停用。被拒绝的命令不会执行，AI 会收到“为什么被拒”，然后自己换做法。', h('br'),
          '2. 想试某条命令会不会被拦：在“试试命令”里输入并测试。', h('br'),
          '3. 想加规则：改“规则文件”里的 JSON 后点保存；不会写可复制“给 AI 的提示词”。'),
        notice ? h('p', { style: { fontSize: '13px', color: notice.includes('失败') || notice.includes('错误') ? '#e5484d' : '#2f9e44' } }, notice) : null,
        state.errors.length > 0 ? h('div', { style: { fontSize: '12px', color: '#e5484d', marginTop: '8px' } }, '规则文件有错误，已跳过无效规则：', h('br'), state.errors.join('；')) : null,
        h('h3', { style: H3 }, '内置强制闸门（' + (state.gates || []).length + ' 条，始终生效、不可关闭）'),
        (state.gates || []).map(gate =>
          h('div', { key: gate.id, style: ROW },
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: '13px', fontWeight: 500 } }, gate.title),
              h('div', { style: { fontSize: '12px', opacity: 0.7, marginTop: '2px' } }, gate.description),
            ),
            h('span', { style: TAG }, '强制'),
          )),
        h('h3', { style: H3 }, '规则（' + state.rules.length + ' 条）'),
        h('div', { style: { ...ROW, fontSize: '11px', opacity: 0.6, padding: '4px 0' } },
          h('div', { style: { flex: 1 } }, '规则（AI 不能做 / 必须做） / 什么时候触发'),
          h('span', null, '触发后'),
          h('span', { style: { width: '62px', textAlign: 'center' } }, '启用'),
        ),
        state.rules.length === 0 ? h('p', { style: { fontSize: '13px' } }, '没有规则') : state.rules.map(rule =>
          h('div', { key: rule.id, style: ROW },
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: '13px', fontWeight: 500 } }, rule.title),
              h('div', { style: { fontSize: '12px', opacity: 0.7, marginTop: '2px' } }, '什么时候触发：' + rule.description),
            ),
            h('span', { style: TAG }, ACTION_LABEL[rule.action] || rule.action),
            h('label', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer', whiteSpace: 'nowrap', width: '62px' } },
              h('input', { type: 'checkbox', checked: rule.enabled, onChange: () => toggle(rule) }),
              rule.enabled ? '启用' : '关闭'),
          )),
        h('h3', { style: H3 }, '试试命令'),
        h('div', { style: { display: 'flex', gap: '8px' } },
          h('input', { style: INPUT, placeholder: '例如：chown www:www /etc/passwd', value: command, onChange: event => setCommand(event.target.value) }),
          h('button', { style: BTN, onClick: test }, '测试'),
        ),
        result ? h('p', { style: { fontSize: '13px', margin: '8px 0 0', color: result.blocked ? '#e5484d' : '#2f9e44' } },
          result.blocked ? '会拦截（' + (ACTION_LABEL[result.action] || result.action) + '）：' + result.title + ' — ' + result.reason : '不会拦截') : null,
        h('h3', { style: H3 }, '规则文件（JSON）'),
        h('textarea', { style: { ...INPUT, minHeight: '220px', lineHeight: 1.5 }, value: text, onChange: event => setText(event.target.value), spellCheck: false }),
        h('div', { style: { display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' } },
          h('button', { style: BTN, onClick: saveRules }, '保存规则'),
          h('button', { style: BTN, onClick: resetRules }, '恢复默认'),
          h('button', { style: BTN, onClick: copyPrompt }, '复制给 AI 的提示词'),
        ),
        h('details', { style: { marginTop: '10px', fontSize: '12px', opacity: 0.85 } },
          h('summary', { style: { cursor: 'pointer' } }, '给 AI 的提示词（复制到任意能读本地文件的模型）'),
          h('p', { style: { lineHeight: 1.6 } }, PROMPT),
        ),
        h('h3', { style: H3 }, '最近命中'),
        state.hits.length === 0 ? h('p', { style: { fontSize: '13px', opacity: 0.7 } }, '还没有命中记录') : state.hits.slice().reverse().map((hit, index) =>
          h('div', { key: index, style: { fontSize: '12px', padding: '6px 0', borderBottom: '1px solid rgba(128,128,128,0.12)' } },
            h('div', null, hit.title + ' · ' + (ACTION_LABEL[hit.action] || hit.action) + ' · ' + hit.tool),
            h('div', { style: { opacity: 0.65 } }, new Date(hit.at).toLocaleString() + ' — ' + hit.reason),
          )),
      );
    }

    return {
      name: 'rule-guard',
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'rule-guard',
          order: 31,
          label: () => 'Hook 强制约束',
        }, RuleGuardSection));
      },
    };
  },
});
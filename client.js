// Settings section for Hook Guard: summary, always-on gates, searchable rule list, command test, and JSON editor.
window.__ModuleLoader__.load({
  id: '@yiqirq/rule-guard',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;
    const CARD = { background: 'rgba(128,128,128,0.06)', borderRadius: '10px', padding: '16px' };
    const ROW = { display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 0', borderBottom: '1px solid rgba(128,128,128,0.14)' };
    const TAG = { fontSize: '11px', padding: '2px 8px', borderRadius: '8px', background: 'rgba(128,128,128,0.14)', whiteSpace: 'nowrap' };
    const BTN = { padding: '7px 14px', borderRadius: '8px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', color: 'inherit', fontSize: '13px', cursor: 'pointer', minHeight: '32px' };
    const INPUT = { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '8px', border: '1px solid rgba(128,128,128,0.35)', background: 'transparent', color: 'inherit', fontSize: '13px', fontFamily: 'ui-monospace, Consolas, monospace' };
    const H3 = { fontSize: '15px', margin: '0 0 12px', fontWeight: 600 };
    const MUTED = { fontSize: '12px', opacity: 0.72, lineHeight: 1.6 };
    const ACTION_LABEL = { deny: '直接拒绝', ask: '先问你', allow: '放行' };
    const PROMPT = [
      '请阅读本机 ~/.dsh/plugins/rule-guard/docs/AUTHORING.md 和 ~/.dsh/AGENTS.md，把其中可以用命令文本判断的规则写成',
      ' ~/.dsh/rule-guard.rules.json（只输出 JSON，不要解释）。要求：每条含 id/title/description/action/match/reason；',
      'action 只能是 deny 或 ask；match 条件只能使用 AUTHORING.md 里列出的字段；改完提醒我在 设置 → Hook 强制约束 里点“保存规则”。',
    ].join('');

    function Summary({ state }) {
      const active = state.rules.filter(rule => rule.enabled).length;
      const items = [
        [state.rules.length, '条规则'],
        [active, '条已启用'],
        [(state.gates || []).length, '条强制闸门'],
        [state.hits.length, '次命中'],
      ];
      return h('div', { style: { display: 'flex', gap: '24px', flexWrap: 'wrap', padding: '16px', borderRadius: '10px', background: 'rgba(128,128,128,0.06)', marginBottom: '20px' } },
        items.map(([value, label]) => h('div', { key: label },
          h('div', { style: { fontSize: '20px', fontWeight: 600, lineHeight: 1.2 } }, value),
          h('div', { style: { fontSize: '12px', opacity: 0.7, marginTop: '2px' } }, label),
        )),
      );
    }

    function RuleGuardSection() {
      const [state, setState] = useState({ rules: [], gates: [], hits: [], errors: [], source: '' });
      const [text, setText] = useState('');
      const [loading, setLoading] = useState(true);
      const [notice, setNotice] = useState('');
      const [command, setCommand] = useState('');
      const [result, setResult] = useState(null);
      const [query, setQuery] = useState('');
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
      const setAction = (rule, action) => post('/rule-guard/action', { id: rule.id, action }, applyState);
      const copyPrompt = () => {
        if (navigator.clipboard) navigator.clipboard.writeText(PROMPT).then(() => setNotice('提示词已复制，粘贴给任意支持读文件的模型即可')).catch(() => setNotice('复制失败，请手动选中下方提示词'));
        else setNotice('浏览器不支持自动复制，请手动选中下方提示词');
      };
      if (loading) return h('p', { style: { fontSize: '13px' } }, '加载中…');
      const keyword = query.trim().toLowerCase();
      const rules = state.rules.filter(rule => !keyword || rule.id.toLowerCase().includes(keyword) || rule.title.toLowerCase().includes(keyword) || rule.description.toLowerCase().includes(keyword));

      return h('div', { style: { maxWidth: '880px' } },
        h(Summary, { state }),
        notice ? h('p', { style: { fontSize: '13px', margin: '0 0 12px', color: notice.includes('失败') || notice.includes('错误') ? '#e5484d' : '#2f9e44' } }, notice) : null,
        state.errors.length > 0 ? h('div', { style: { fontSize: '12px', color: '#e5484d', marginBottom: '12px' } }, '规则文件有错误，已跳过无效规则：', state.errors.join('；')) : null,

        h('section', { style: { marginBottom: '24px' } },
          h('h3', { style: H3 }, '内置强制闸门', h('span', { style: { ...TAG, marginLeft: '8px', fontWeight: 400, opacity: 0.8 } }, '始终生效 · 不可关闭')),
          h('div', { style: CARD },
            (state.gates || []).map((gate, index) =>
              h('div', { key: gate.id, style: { ...ROW, ...(index === state.gates.length - 1 ? { borderBottom: 'none', paddingBottom: 0 } : {}) } },
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('div', { style: { fontSize: '13px', fontWeight: 500 } }, gate.title),
                  h('div', { style: { ...MUTED, marginTop: '2px' } }, gate.description),
                ),
                h('span', { style: TAG }, '强制'),
              )),
          ),
        ),

        h('section', { style: { marginBottom: '24px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '12px' } },
            h('h3', { style: { ...H3, margin: 0 } }, '规则', h('span', { style: { ...TAG, marginLeft: '8px', fontWeight: 400, opacity: 0.8 } }, keyword ? '匹配 ' + rules.length + ' / 共 ' + state.rules.length + ' 条' : state.rules.length + ' 条')),
            h('input', { style: { ...INPUT, width: '220px', fontFamily: 'inherit' }, placeholder: '搜索规则名称或描述', value: query, onChange: event => setQuery(event.target.value) }),
          ),
          h('div', { style: CARD },
            rules.length === 0 ? h('p', { style: { fontSize: '13px', opacity: 0.7, margin: 0 } }, '没有匹配的规则') :
            h('div', { style: { maxHeight: '420px', overflowY: 'auto', paddingRight: '4px' } },
              rules.map((rule, index) =>
                h('div', { key: rule.id, style: { ...ROW, opacity: rule.enabled ? 1 : 0.6, ...(index === rules.length - 1 ? { borderBottom: 'none' } : {}) } },
                  h('div', { style: { flex: 1, minWidth: 0 } },
                    h('div', { style: { fontSize: '13px', fontWeight: 500 } }, rule.title),
                    h('div', { style: { ...MUTED, marginTop: '2px' } }, rule.description),
                    h('div', { style: { fontSize: '11px', opacity: 0.55, marginTop: '4px', fontFamily: 'ui-monospace, Consolas, monospace' } }, rule.id),
                  ),
                  h('select', {
                    style: { ...TAG, border: '1px solid rgba(128,128,128,0.3)', padding: '3px 6px', cursor: 'pointer', fontFamily: 'inherit' },
                    value: rule.action,
                    onChange: event => setAction(rule, event.target.value),
                  }, Object.keys(ACTION_LABEL).filter(key => key !== 'allow').map(key =>
                    h('option', { key, value: key }, ACTION_LABEL[key]),
                  )),
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer', whiteSpace: 'nowrap', minWidth: '62px', minHeight: '32px' } },
                    h('input', { type: 'checkbox', checked: rule.enabled, onChange: () => toggle(rule) }),
                    rule.enabled ? '启用' : '关闭'),
                )),
            ),
          ),
        ),

        h('section', { style: { marginBottom: '24px' } },
          h('h3', { style: H3 }, '试试命令'),
          h('div', { style: { ...CARD, padding: '12px' } },
            h('div', { style: { display: 'flex', gap: '8px' } },
              h('input', { style: INPUT, placeholder: '例如：chown www:www /etc/passwd', value: command, onChange: event => setCommand(event.target.value) }),
              h('button', { style: BTN, onClick: test }, '测试'),
            ),
            result ? h('p', { style: { fontSize: '13px', margin: '10px 0 0', color: result.blocked ? '#e5484d' : '#2f9e44' } },
              result.blocked ? '会拦截（' + (ACTION_LABEL[result.action] || result.action) + '）：' + result.title + ' — ' + result.reason : '不会拦截') : null,
          ),
        ),

        h('details', { style: { ...CARD, marginBottom: '16px' } },
          h('summary', { style: { cursor: 'pointer', fontSize: '14px', fontWeight: 600 } }, '规则文件（JSON）'),
          h('p', { style: { ...MUTED, margin: '8px 0' } }, '改完点保存立即生效；不会写可复制“给 AI 的提示词”。'),
          h('textarea', { style: { ...INPUT, minHeight: '240px', lineHeight: 1.5, marginTop: '8px' }, value: text, onChange: event => setText(event.target.value), spellCheck: false }),
          h('div', { style: { display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' } },
            h('button', { style: BTN, onClick: saveRules }, '保存规则'),
            h('button', { style: BTN, onClick: resetRules }, '恢复默认'),
            h('button', { style: BTN, onClick: copyPrompt }, '复制给 AI 的提示词'),
          ),
          h('details', { style: { marginTop: '12px', ...MUTED } },
            h('summary', { style: { cursor: 'pointer' } }, '给 AI 的提示词（复制到任意能读本地文件的模型）'),
            h('p', { style: { lineHeight: 1.6 } }, PROMPT),
          ),
        ),

        h('details', { style: CARD },
          h('summary', { style: { cursor: 'pointer', fontSize: '14px', fontWeight: 600 } }, '最近命中（' + state.hits.length + ' 条）'),
          h('div', { style: { marginTop: '8px' } },
            state.hits.length === 0 ? h('p', { style: { ...MUTED, margin: 0 } }, '还没有命中记录') : state.hits.slice().reverse().map((hit, index) =>
              h('div', { key: index, style: { fontSize: '12px', padding: '8px 0', borderBottom: '1px solid rgba(128,128,128,0.12)' } },
                h('div', null, hit.title + ' · ' + (ACTION_LABEL[hit.action] || hit.action) + ' · ' + hit.tool),
                h('div', { style: { opacity: 0.65, marginTop: '2px' } }, new Date(hit.at).toLocaleString() + ' — ' + hit.reason),
              )),
          ),
        ),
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

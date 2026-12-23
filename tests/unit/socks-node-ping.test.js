import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ManualNodeCard from '../../src/components/nodes/ManualNodeCard.vue';
import ManualNodeList from '../../src/components/nodes/ManualNodeList.vue';
import { useManualNodes } from '../../src/composables/useManualNodes.js';
import { createI18n, setLocale } from '../../src/i18n/index.js';
import { messages } from '../../src/i18n/messages.js';
import { useDataStore } from '../../src/stores/useDataStore.js';
import { api, APIError } from '../../src/lib/http.js';

vi.mock('../../src/stores/toast.js', () => ({
    useToastStore: () => ({ showToast: vi.fn() }),
}));

// 主机与账号均为虚构
const SOCKS = {
    id: 'socks',
    name: '落地代理',
    enabled: true,
    url: `socks://${btoa('demo-user:demo-pass')}@proxy.example.com:1080#A`,
};
const TROJAN = {
    id: 'trojan',
    name: '普通节点',
    enabled: true,
    url: 'trojan://demo-pass@proxy.example.com:443#B',
};

describe('节点页测试 SOCKS5 节点', () => {
    let post;
    let browserFetch;

    beforeEach(() => {
        setActivePinia(createPinia());
        setLocale('zh-CN');
        post = vi.spyOn(api, 'post');
        browserFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({});
        useDataStore().hydrateFromData({ misubs: [SOCKS, TROJAN], profiles: [] });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        localStorage.clear();
    });

    async function test(id) {
        const nodes = useManualNodes(vi.fn());
        await nodes.pingNodeId(id);
        return nodes.pingResults.value[id];
    }

    it.each([
        [{ status: 'ok', latency: 235 }, 'ok', '可用 235ms'],
        [{ status: 'auth_rejected', reason: 'wrong_account' }, 'error', '账号被拒绝'],
        [{ status: 'unreachable', reason: 'timeout' }, 'error', '连不上'],
        [{ status: 'untestable', reason: 'runtime' }, 'error', '无法测试'],
    ])('结果 %o 显示为 %s「%s」，悬停有原因', async (data, status, label) => {
        post.mockResolvedValue({ success: true, data });

        const result = await test('socks');

        expect(result).toMatchObject({ status, label });
        expect(result.message).not.toContain('manualNodes.');
        for (const component of [ManualNodeCard, ManualNodeList]) {
            const badge = mount(component, {
                props: { node: SOCKS, index: 1, pingResult: result },
                global: { plugins: [createPinia(), createI18n({ initialLocale: 'zh-CN' })] },
            });
            expect(badge.text()).toContain(label);
            expect(badge.html()).toContain(`title="${result.message}"`);
        }
    });

    it('只把节点 ID 发给服务端，不在浏览器里直连代理端口', async () => {
        post.mockResolvedValue({ success: true, data: { status: 'ok', latency: 1 } });

        await test('socks');

        expect(post).toHaveBeenCalledWith(
            '/api/nodes/socks_test',
            { id: 'socks' },
            expect.anything()
        );
        expect(browserFetch).not.toHaveBeenCalled();
    });

    it('其他协议的节点仍在浏览器里测试', async () => {
        await test('trojan');

        expect(post).not.toHaveBeenCalled();
        expect(browserFetch).toHaveBeenCalledTimes(1);
    });

    it('新增或改过链接但没保存的节点，提示先保存，不拿旧数据测试', async () => {
        const store = useDataStore();
        store.addSubscription({ ...SOCKS, id: 'new' });
        store.updateSubscription('socks', { url: SOCKS.url.replace('1080', '1081') });

        expect((await test('new')).label).toBe('未保存');
        expect((await test('socks')).label).toBe('未保存');
        expect(post).not.toHaveBeenCalled();
    });

    it('接口本身出错时显示测试失败，不会误报成代理的问题', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        post.mockRejectedValue(new APIError('节点不存在或尚未保存', 404));

        expect(await test('socks')).toMatchObject({
            status: 'error',
            label: '测试失败',
            message: 'HTTP 404: 节点不存在或尚未保存',
        });
    });

    it('中英文文案齐全', () => {
        const shape = (value) =>
            Object.entries(value).map(([key, item]) =>
                typeof item === 'object' ? [key, shape(item)] : key
            );
        expect(shape(messages['en-US'].manualNodes.socks)).toEqual(
            shape(messages['zh-CN'].manualNodes.socks)
        );
    });
});

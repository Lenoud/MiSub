import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { generateBuiltinClashConfig } from '../../functions/modules/subscription/builtin-clash-generator.js';

// 全部是虚构的主机与账号
const HOST = 'proxy.example.com';
const NAME = '测试落地';

function buildProxy(link) {
    const config = yaml.load(generateBuiltinClashConfig(link, {}));
    return config.proxies.filter((proxy) => proxy.server === HOST);
}

describe('SOCKS 链接生成 Clash 节点', () => {
    it.each([
        ['base64 账号', (user, pass) => `socks://${btoa(`${user}:${pass}`)}`],
        [
            'base64 账号且等号写成 %3D',
            (user, pass) => `socks://${encodeURIComponent(btoa(`${user}:${pass}`))}`,
        ],
        ['明文账号', (user, pass) => `socks://${user}:${encodeURIComponent(pass)}`],
        ['socks5 明文账号', (user, pass) => `socks5://${user}:${encodeURIComponent(pass)}`],
    ])('%s 的链接不会被丢弃，账号密码解析正确', (_label, build) => {
        const link = `${build('demo-user', 'demo:pa@ss')}@${HOST}:1080#${encodeURIComponent(NAME)}`;

        const proxies = buildProxy(link);

        expect(proxies).toHaveLength(1);
        expect(proxies[0]).toMatchObject({
            type: 'socks5',
            server: HOST,
            port: 1080,
            username: 'demo-user',
            password: 'demo:pa@ss',
        });
        expect(proxies[0].name).toContain(NAME);
    });

    it('base64 账号里的密码含百分号时按原文保留', () => {
        const pass = 'p%41ss%';
        const account = encodeURIComponent(btoa(`demo-user:${pass}`));

        const proxies = buildProxy(`socks://${account}@${HOST}:1080#${encodeURIComponent(NAME)}`);

        expect(proxies).toHaveLength(1);
        expect(proxies[0]).toMatchObject({ username: 'demo-user', password: pass });
    });
});

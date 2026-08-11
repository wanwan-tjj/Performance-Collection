import { test, expect } from '@playwright/test';

const ANDROID_DEVICES = [
  { id: 'device-1', status: 'device', isWireless: false },
  { id: '192.168.1.190:5555', status: 'device', isWireless: true },
];

const DEVICE_INFO = {
  brand: 'Xiaomi',
  model: 'Mi 13',
  androidVersion: '16',
};

const IOS_DEVICES = [
  { id: 'udid-ios-1', status: 'connected', isWireless: false, connType: 'usb' },
];

const IOS_DEVICE_INFO = { name: 'iPhone 15', iosVersion: '17.4', productType: 'iPhone15,2' };

async function mockBackend(page, options = {}) {
  const iosAvailable = options.iosAvailable ?? false;
  let sioConfirmed = false;

  await page.route('**/socket.io/**', async route => {
    const url = new URL(route.request().url());
    const transport = url.searchParams.get('transport');
    const sid = url.searchParams.get('sid');

    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
      return;
    }
    if (transport !== 'polling') {
      await route.abort();
      return;
    }
    if (!sid) {
      await route.fulfill({
        status: 200,
        contentType: 'text/plain',
        body: '0{"sid":"mock-sid","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}',
      });
      return;
    }
    const body = sioConfirmed ? '3' : '40{"sid":"mock-sio"}';
    sioConfirmed = true;
    await route.fulfill({ status: 200, contentType: 'text/plain', body });
  });

  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const body = {};

    if (path === '/api/adb/status') Object.assign(body, { available: true, version: '1.0.41' });
    else if (path === '/api/ios/status') {
      Object.assign(body, iosAvailable ? { available: true, version: '0.12.0' } : { available: false, error: 'not available' });
    } else if (path === '/api/adb/devices') Object.assign(body, { devices: ANDROID_DEVICES, deviceInfo: DEVICE_INFO });
    else if (path === '/api/ios/devices') {
      Object.assign(body, iosAvailable ? { devices: IOS_DEVICES, deviceInfo: IOS_DEVICE_INFO } : { devices: [], deviceInfo: null });
    } else if (path === '/api/adb/select-device' || path === '/api/ios/select-device') Object.assign(body, { success: true });
    else if (path === '/api/collect/status') {
      Object.assign(body, {
        state: 'idle', isCollecting: false, sessionId: null, platform: null,
        packageName: '', deviceId: null, intervalMs: 1000, durationMs: 0,
        record: false, startTime: null,
      });
    } else if (path === '/api/collect/start') {
      Object.assign(body, {
        sessionId: 'test-session', platform: 'android', durationMs: 0,
        record: false, startTime: new Date().toISOString(),
        deviceInfo: DEVICE_INFO,
      });
    } else if (path === '/api/collect/stop') Object.assign(body, { status: 'stopped' });
    else if (path === '/api/sessions') Object.assign(body, []);
    else if (path.endsWith('/summary')) {
      Object.assign(body, {
        sessionId: 'test-session', packageName: 'test.game',
        durationSec: 1, dataPoints: 0, droppedDataPoints: 0,
        metrics: {}, battery: {}, network: {},
      });
    }

    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('应用加载并显示主导航', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByText('GAMESCOPE')).toBeVisible();
  for (const label of ['监控面板', '实时采集', '数据图表', '测试报告', '设备管理']) {
    await expect(page.getByRole('button', { name: label })).toBeVisible();
  }
});

test('Android 设备列表在侧边栏展示', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.locator('.sidebar-device-model')).toHaveText(/Xiaomi Mi 13/);
  await expect(page.getByText('ADB 已连接')).toBeVisible();
  await expect(page.locator('.sidebar-device-select')).toContainText('device-1');
});

test('平台在 Android 与 iOS 之间切换', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByText('ADB 已连接')).toBeVisible();
  await page.getByRole('button', { name: 'iOS' }).click();
  await expect(page.getByText('tidevice 不可用')).toBeVisible();
  await page.getByRole('button', { name: 'Android' }).click();
  await expect(page.getByText('ADB 已连接')).toBeVisible();
});

test('报告页面无会话时显示空状态', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/report');
  await expect(page.getByText('暂无历史采集数据')).toBeVisible();
});

test('采集启停：输入包名自动开始，清空包名停止', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  await expect(page.getByText('ADB 已连接')).toBeVisible();
  await page.waitForTimeout(1500);

  const startResponse = page.waitForResponse(
    response => response.url().includes('/api/collect/start') && response.request().method() === 'POST',
  );
  await page.getByPlaceholder('请输入游戏包名').fill('com.tencent.tmgp.sgame');
  await startResponse;
  await expect(page.getByText('采集运行中')).toBeVisible();

  await page.getByRole('button', { name: '实时采集' }).click();
  await expect(page.getByRole('button', { name: '开始记录' })).toBeVisible();

  const stopResponse = page.waitForResponse(
    response => response.url().includes('/api/collect/stop') && response.request().method() === 'POST',
  );
  await page.locator('.control-panel .cyber-input').first().fill('');
  await stopResponse;
  await expect(page.getByText('采集运行中')).toBeHidden();
});

test('iOS 平台：输入 Bundle ID 自动开始，清空包名停止', async ({ page }) => {
  await mockBackend(page, { iosAvailable: true });
  await page.goto('/');
  await expect(page.getByText('ADB 已连接')).toBeVisible();
  await page.getByRole('button', { name: 'iOS' }).click();
  await expect(page.getByText('tidevice 就绪')).toBeVisible();
  await page.waitForTimeout(1500);

  const startResponse = page.waitForResponse(
    response => response.url().includes('/api/collect/start') && response.request().method() === 'POST',
  );
  await page.getByPlaceholder('请输入游戏包名').fill('com.tencent.sgame');
  await startResponse;
  await expect(page.getByText('采集运行中')).toBeVisible();

  await page.getByRole('button', { name: '实时采集' }).click();
  await expect(page.getByRole('button', { name: '开始记录' })).toBeVisible();

  const stopResponse = page.waitForResponse(
    response => response.url().includes('/api/collect/stop') && response.request().method() === 'POST',
  );
  await page.locator('.control-panel .cyber-input').first().fill('');
  await stopResponse;
  await expect(page.getByText('采集运行中')).toBeHidden();
});

test('主导航可切换到各页面', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  const cases = [
    ['实时采集', '实时采集'],
    ['数据图表', '数据图表'],
    ['测试报告', '测试报告'],
    ['设备管理', '设备管理'],
  ];
  for (const [label, title] of cases) {
    await page.getByRole('button', { name: label }).click();
    await expect(page.getByText(title).first()).toBeVisible();
  }
});

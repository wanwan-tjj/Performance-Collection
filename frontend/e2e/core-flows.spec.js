import { expect, test } from '@playwright/test';

const androidDevices = {
  devices: [
    { id: 'emulator-5554', status: 'device', connType: 'usb', isWireless: false },
    { id: '192.168.1.20:5555', status: 'device', connType: 'wifi', isWireless: true },
  ],
  deviceInfo: {
    brand: 'Google',
    model: 'Pixel 8',
    androidVersion: '14',
    sdkVersion: '34',
  },
};

const iosDevices = {
  devices: [{ id: 'ios-device-1', status: 'connected', connType: 'usb', isWireless: false }],
  deviceInfo: {
    name: 'iPhone 15',
    iosVersion: '17.4',
  },
};

async function mockBackend(page) {
  const requests = [];

  await page.route(/socket\.io/, async route => {
    const url = new URL(route.request().url());
    const transport = url.searchParams.get('transport');
    const sid = url.searchParams.get('sid');

    if (transport !== 'polling') {
      await route.abort();
      return;
    }

    if (!sid) {
      await route.fulfill({
        contentType: 'text/plain; charset=UTF-8',
        body: '0{"sid":"e2e-session","upgrades":[],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}',
      });
      return;
    }

    if (route.request().method() === 'POST') {
      await route.fulfill({ contentType: 'text/plain; charset=UTF-8', body: 'ok' });
      return;
    }

    await route.fulfill({ contentType: 'text/plain; charset=UTF-8', body: '40' });
  });

  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    requests.push({ path, method, body: request.postDataJSON() });

    const responses = {
      'GET /api/adb/status': { available: true, version: '35.0.1' },
      'GET /api/ios/status': { available: true, version: '0.12.0' },
      'GET /api/adb/devices': androidDevices,
      'GET /api/ios/devices': iosDevices,
      'GET /api/collect/status': { state: 'idle', isCollecting: false },
      'GET /api/sessions': [],
      'POST /api/adb/select-device': { success: true },
      'POST /api/ios/select-device': { success: true },
      'POST /api/collect/start': {
        success: true,
        sessionId: 'session-e2e',
        record: true,
        durationMs: 30000,
        startTime: new Date().toISOString(),
        deviceInfo: androidDevices.deviceInfo,
      },
      'POST /api/collect/stop': { success: true },
    };
    const response = responses[`${method} ${path}`];

    if (!response) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: `Unhandled mock: ${method} ${path}` }) });
      return;
    }

    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(response) });
  });

  return requests;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.clear());
});

test('加载应用并在 Android 与 iOS 设备间切换', async ({ page }) => {
  const requests = await mockBackend(page);
  await page.goto('/');

  await expect(page.getByRole('heading', { name: '监控面板' })).toBeVisible();
  await expect(page.getByText('ADB 已连接')).toBeVisible();
  await expect(page.getByRole('combobox').first()).toHaveValue('emulator-5554');
  await expect(page.getByText('Google Pixel 8').first()).toBeVisible();

  await page.getByRole('button', { name: 'iOS' }).click();

  await expect(page.getByText('tidevice 就绪')).toBeVisible();
  await expect(page.getByText('ios-device-1')).toBeVisible();
  await expect(page.getByText('iPhone 15').first()).toBeVisible();
  await expect.poll(() => requests.some(request => request.path === '/api/ios/select-device')).toBe(true);
});

test('使用 mock 后端完成录制采集的启动与停止', async ({ page }) => {
  const requests = await mockBackend(page);
  await page.goto('/live');

  await expect(page.getByRole('heading', { name: '实时采集' })).toBeVisible();
  await page.getByPlaceholder('e.g. com.tencent.tmgp.sgame').fill('com.example.game');
  await page.locator('.control-panel select').nth(1).selectOption('30');
  await page.getByRole('button', { name: '开始采集' }).click();

  await expect(page.getByRole('button', { name: '停止采集' })).toBeVisible();
  await expect(page.getByText('采集运行中')).toBeVisible();
  await expect(page.getByText('REC')).toBeVisible();

  const startRequest = requests.find(request => request.path === '/api/collect/start' && request.body?.record === true);
  expect(startRequest?.body).toMatchObject({
    packageName: 'com.example.game',
    platform: 'android',
    deviceId: 'emulator-5554',
    intervalMs: 1000,
    durationMs: 30000,
    record: true,
  });

  await page.getByRole('button', { name: '停止采集' }).click();

  await expect(page.getByRole('button', { name: '开始采集' })).toBeVisible();
  await expect(page.getByText('采集运行中')).toHaveCount(0);
  await expect.poll(() => requests.some(request => request.path === '/api/collect/stop')).toBe(true);
});

test('无历史会话时展示报告空状态并保持导航可用', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/report');

  await expect(page.getByRole('heading', { name: '测试报告' })).toBeVisible();
  await expect(page.getByText('暂无历史采集数据')).toBeVisible();
  await expect(page.getByText('前往"实时采集"页面开始采集数据')).toBeVisible();

  await page.getByRole('button', { name: '设备管理' }).click();
  await expect(page.getByRole('heading', { name: '设备管理' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'ADB 服务状态' })).toBeVisible();
  await expect(page.getByText('2 台')).toBeVisible();
});

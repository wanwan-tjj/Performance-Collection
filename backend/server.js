const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const ADBCollector = require('./adb-collector');
const ReportGenerator = require('./utils/report-generator');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 50 * 1024 * 1024,
});

app.use(cors());
app.use(express.json());

const collector = new ADBCollector();
const reportGen = new ReportGenerator();

// ============ REST API ============

// ADB 状态检查
app.get('/api/adb/status', async (req, res) => {
  const status = await collector.checkADB();
  res.json(status);
});

// 设备列表
app.get('/api/adb/devices', async (req, res) => {
  const devices = await collector.listDevices();
  if (devices.length > 0) {
    const info = await collector.getDeviceInfo();
    res.json({ devices, deviceInfo: info });
  } else {
    res.json({ devices: [], deviceInfo: null });
  }
});

// 无线连接设备
app.post('/api/adb/connect', async (req, res) => {
  const { ip, port = 5555 } = req.body;
  if (!ip) return res.status(400).json({ error: '请提供设备IP地址' });
  const result = await collector.connectWireless(ip, port);
  if (result.success) {
    const info = await collector.getDeviceInfo();
    res.json({ ...result, deviceInfo: info });
  } else {
    res.json(result);
  }
});

// 断开无线连接
app.post('/api/adb/disconnect', async (req, res) => {
  const { ip, port = 5555 } = req.body;
  const result = await collector.disconnectWireless(ip, port);
  res.json(result);
});

// 重启 ADB 服务器
app.post('/api/adb/restart-server', async (req, res) => {
  try {
    const result = await collector.restartADBServer();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 设置当前使用的设备
app.post('/api/adb/select-device', (req, res) => {
  const { deviceId } = req.body;
  collector.setDevice(deviceId);
  res.json({ success: true, deviceId });
});

// ============ 统一采集端点（record 参数控制是否记录数据）============
app.post('/api/collect/start', async (req, res) => {
  const { packageName, deviceId, intervalMs = 1000, durationMs = 0, record = true } = req.body;
  if (!packageName) {
    return res.status(400).json({ error: '请提供应用包名' });
  }

  // 指定设备
  if (deviceId) {
    collector.setDevice(deviceId);
  }

  const deviceInfo = await collector.getDeviceInfo();
  const sessionId = uuidv4().slice(0, 8);

  // 如果已有任务在运行，先停止再启动（无缝切换包名）
  if (collector.isCollecting) {
    collector.stopCollecting();
  }

  // 仅在 record=true 时创建报告会话
  if (record) {
    reportGen.createSession(sessionId, {
      packageName,
      deviceModel: deviceInfo?.model || '未知',
      deviceBrand: deviceInfo?.brand || '未知',
      androidVersion: deviceInfo?.androidVersion || '未知',
    });
  }

  const started = collector.startCollecting(packageName, (data) => {
    if (record) {
      reportGen.addData(sessionId, data);
    }
    io.emit('performance-data', { sessionId, data });
  }, intervalMs, durationMs);

  if (!started) {
    return res.status(409).json({ error: '已有采集任务在运行，请先停止' });
  }

  // 设置停止回调：定时器到期或手动停止时通知前端
  collector._onStopped = () => {
    io.emit('collection-stopped');
  };

  res.json({ sessionId, deviceInfo, status: 'started', durationMs, record });
});

// 停止采集
app.post('/api/collect/stop', (req, res) => {
  collector.stopCollecting();
  io.emit('collection-stopped');
  res.json({ status: 'stopped' });
});

// 采集状态
app.get('/api/collect/status', (req, res) => {
  res.json(collector.getStatus());
});

// 所有会话列表
app.get('/api/sessions', (req, res) => {
  res.json(reportGen.getAllSessions());
});

// 会话摘要
app.get('/api/sessions/:id/summary', (req, res) => {
  const summary = reportGen.getSessionSummary(req.params.id);
  if (!summary) return res.status(404).json({ error: '会话不存在' });
  res.json(summary);
});

// 会话原始数据
app.get('/api/sessions/:id/data', (req, res) => {
  const data = reportGen.getSessionData(req.params.id);
  res.json(data);
});

// 导出 Excel
app.get('/api/sessions/:id/export/excel', async (req, res) => {
  try {
    const buffer = await reportGen.generateExcel(req.params.id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename=performance-report-${req.params.id}.xlsx`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 导出 PDF
app.get('/api/sessions/:id/export/pdf', async (req, res) => {
  try {
    const buffer = await reportGen.generatePDF(req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=performance-report-${req.params.id}.pdf`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 静态文件服务
app.use(express.static(path.join(__dirname, '..', 'frontend', 'dist')));

// ============ WebSocket ============
io.on('connection', (socket) => {
  console.log('客户端已连接:', socket.id);

  socket.on('disconnect', () => {
    console.log('客户端已断开:', socket.id);
  });
});

const PORT = process.env.PORT || 3001;

// 启动日志
const LOG_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

const startupLog = (msg) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(path.join(LOG_DIR, 'server.log'), line + '\n'); } catch {}
};

startupLog('后端服务启动中...');

server.listen(PORT, () => {
  startupLog(`服务已启动，端口: ${PORT}`);
  startupLog(`HTTP: http://localhost:${PORT}`);
  startupLog(`WebSocket: ws://localhost:${PORT}`);
}).on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    startupLog(`[FATAL] 端口 ${PORT} 已被占用，请先关闭占用该端口的进程`);
    startupLog(`[FATAL] 可运行 stop.bat 清理残留进程`);
  } else if (err.code === 'EACCES') {
    startupLog(`[FATAL] 无权监听端口 ${PORT}，请以管理员权限运行`);
  } else {
    startupLog(`[FATAL] 服务启动失败: ${err.message}`);
  }
  process.exit(1);
});
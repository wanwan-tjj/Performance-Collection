const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const path = require('path');

class ReportGenerator {
  constructor() {
    this.dataSessions = new Map();
  }

  createSession(sessionId, sessionInfo) {
    this.dataSessions.set(sessionId, {
      info: sessionInfo,
      data: [],
      startTime: Date.now(),
    });
  }

  addData(sessionId, dataPoint) {
    const session = this.dataSessions.get(sessionId);
    if (session) {
      session.data.push(dataPoint);
    }
  }

  getSession(sessionId) {
    return this.dataSessions.get(sessionId);
  }

  getAllSessions() {
    const sessions = [];
    for (const [id, session] of this.dataSessions) {
      sessions.push({
        id,
        ...session.info,
        dataPoints: session.data.length,
        startTime: session.startTime,
        duration: session.data.length > 0
          ? (session.data[session.data.length - 1].timestamp - session.data[0].timestamp) / 1000
          : 0,
      });
    }
    return sessions;
  }

  getSessionData(sessionId) {
    const session = this.dataSessions.get(sessionId);
    return session ? session.data : [];
  }

  getSessionSummary(sessionId) {
    const session = this.dataSessions.get(sessionId);
    if (!session || session.data.length === 0) return null;

    const data = session.data;
    const calcStats = (arr) => {
      if (arr.length === 0) return { avg: 0, min: 0, max: 0, stdDev: 0 };
      const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
      const variance = arr.reduce((a, b) => a + Math.pow(b - avg, 2), 0) / arr.length;
      return {
        avg: Math.round(avg * 100) / 100,
        min: Math.round(Math.min(...arr) * 100) / 100,
        max: Math.round(Math.max(...arr) * 100) / 100,
        stdDev: Math.round(Math.sqrt(variance) * 100) / 100,
      };
    };

    const fpsValues = data.map(d => d.fps?.fps || 0);
    const systemCpuValues = data.map(d => d.cpu?.system || 0);
    const appCpuValues = data.map(d => d.cpu?.app || 0);
    const gpuValues = data.map(d => d.gpu?.usage || 0);
    const memValues = data.map(d => d.memory?.pss || 0);
    const tempValues = data.map(d => d.temperature?.cpu || 0);
    const battValues = data.map(d => d.battery?.level || 0);
    const netValues = data.map(d => d.network?.latency || -1).filter(v => v > 0);
    const jankValues = data.map(d => d.fps?.jankRate || 0);

    return {
      sessionInfo: session.info,
      duration: Math.round((data[data.length - 1].timestamp - data[0].timestamp) / 1000),
      dataPoints: data.length,
      fps: calcStats(fpsValues),
      systemCpu: calcStats(systemCpuValues),
      appCpu: calcStats(appCpuValues),
      gpu: calcStats(gpuValues),
      memory: calcStats(memValues),
      temperature: calcStats(tempValues),
      battery: {
        start: battValues[0] || 0,
        end: battValues[battValues.length - 1] || 0,
        drain: Math.round((battValues[0] - battValues[battValues.length - 1]) * 100) / 100,
      },
      network: calcStats(netValues),
      jank: {
        avgRate: Math.round((jankValues.reduce((a, b) => a + b, 0) / jankValues.length) * 100) / 100,
        maxRate: Math.round(Math.max(...jankValues) * 100) / 100,
      },
    };
  }

  async generateExcel(sessionId) {
    const session = this.dataSessions.get(sessionId);
    if (!session) throw new Error('会话不存在');

    const workbook = new ExcelJS.Workbook();
    const summary = this.getSessionSummary(sessionId);
    if (!summary) throw new Error('会话数据为空，无法生成报告');

    // 摘要 Sheet
    const summarySheet = workbook.addWorksheet('性能摘要');
    summarySheet.columns = [
      { header: '指标', key: 'metric', width: 20 },
      { header: '平均值', key: 'avg', width: 15 },
      { header: '最小值', key: 'min', width: 15 },
      { header: '最大值', key: 'max', width: 15 },
      { header: '标准差', key: 'stdDev', width: 15 },
    ];

    summarySheet.addRow({ metric: '测试信息', avg: '', min: '', max: '', stdDev: '' });
    summarySheet.addRow({ metric: '应用包名', avg: session.info.packageName || '', min: '', max: '', stdDev: '' });
    summarySheet.addRow({ metric: '设备型号', avg: session.info.deviceModel || '', min: '', max: '', stdDev: '' });
    summarySheet.addRow({ metric: '测试时长(秒)', avg: summary.duration, min: '', max: '', stdDev: '' });
    summarySheet.addRow({ metric: '数据点数', avg: summary.dataPoints, min: '', max: '', stdDev: '' });
    summarySheet.addRow({ metric: '', avg: '', min: '', max: '', stdDev: '' });

    if (summary) {
      summarySheet.addRow({ metric: 'FPS (帧/秒)', avg: summary.fps.avg, min: summary.fps.min, max: summary.fps.max, stdDev: summary.fps.stdDev });
      summarySheet.addRow({ metric: '全局CPU (%)', avg: summary.systemCpu.avg, min: summary.systemCpu.min, max: summary.systemCpu.max, stdDev: summary.systemCpu.stdDev });
      summarySheet.addRow({ metric: '应用CPU (%)', avg: summary.appCpu.avg, min: summary.appCpu.min, max: summary.appCpu.max, stdDev: summary.appCpu.stdDev });
      summarySheet.addRow({ metric: 'GPU (%)', avg: summary.gpu.avg, min: summary.gpu.min, max: summary.gpu.max, stdDev: summary.gpu.stdDev });
      summarySheet.addRow({ metric: '内存 PSS (MB)', avg: summary.memory.avg, min: summary.memory.min, max: summary.memory.max, stdDev: summary.memory.stdDev });
      summarySheet.addRow({ metric: '温度 (°C)', avg: summary.temperature.avg, min: summary.temperature.min, max: summary.temperature.max, stdDev: summary.temperature.stdDev });
      summarySheet.addRow({ metric: '电量消耗 (%)', avg: summary.battery.drain, min: '', max: '', stdDev: '' });
      summarySheet.addRow({ metric: '网络延迟 (ms)', avg: summary.network.avg, min: summary.network.min, max: summary.network.max, stdDev: summary.network.stdDev });
      summarySheet.addRow({ metric: '卡顿率 (%)', avg: summary.jank.avgRate, min: '', max: summary.jank.maxRate, stdDev: '' });
    }

    // 设置样式
    summarySheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    summarySheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A1A2E' } };

    // 原始数据 Sheet
    const dataSheet = workbook.addWorksheet('原始数据');
    dataSheet.columns = [
      { header: '时间', key: 'time', width: 25 },
      { header: 'FPS', key: 'fps', width: 10 },
      { header: '帧时间(ms)', key: 'frameTime', width: 15 },
      { header: '全局CPU(%)', key: 'systemCpu', width: 14 },
      { header: '应用CPU(%)', key: 'appCpu', width: 14 },
      { header: 'GPU(%)', key: 'gpu', width: 10 },
      { header: '内存PSS(MB)', key: 'memory', width: 15 },
      { header: '温度(°C)', key: 'temperature', width: 12 },
      { header: '电量(%)', key: 'battery', width: 10 },
      { header: '网络延迟(ms)', key: 'network', width: 15 },
      { header: '卡顿率(%)', key: 'jankRate', width: 12 },
    ];

    dataSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    dataSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A1A2E' } };

    for (const d of session.data) {
      dataSheet.addRow({
        time: d.time,
        fps: d.fps?.fps || 0,
        frameTime: d.fps?.avgFrameTime || 0,
        systemCpu: d.cpu?.system || 0,
        appCpu: d.cpu?.app || 0,
        gpu: d.gpu?.usage || 0,
        memory: d.memory?.pss || 0,
        temperature: d.temperature?.cpu || 0,
        battery: d.battery?.level || 0,
        network: d.network?.latency || -1,
        jankRate: d.fps?.jankRate || 0,
      });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return buffer;
  }

  async generatePDF(sessionId) {
    const session = this.dataSessions.get(sessionId);
    if (!session) throw new Error('会话不存在');

    const summary = this.getSessionSummary(sessionId);
    if (!summary) throw new Error('会话数据为空，无法生成报告');

    const doc = new PDFDocument({ size: 'A4', margin: 50 });

    // 注册中文字体
    const fontPath = path.join(__dirname, '..', 'fonts', 'simhei.ttf');
    doc.registerFont('CJK', fontPath);
    doc.font('CJK');

    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    const pdfPromise = new Promise((resolve) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
    });

    // 标题
    doc.fontSize(24).fillColor('#0ff').text('游戏性能测试报告', { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(12).fillColor('#888').text('Game Performance Test Report', { align: 'center' });
    doc.moveDown(1);

    // 分隔线
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#0ff').stroke();
    doc.moveDown(0.5);

    // 测试信息
    doc.fontSize(14).fillColor('#0ff').text('测试信息');
    doc.moveDown(0.5);
    doc.fontSize(10).fillColor('#ccc');
    doc.text(`应用包名: ${session.info.packageName || 'N/A'}`);
    doc.text(`设备型号: ${session.info.deviceModel || 'N/A'}`);
    doc.text(`测试时长: ${summary.duration} 秒`);
    doc.text(`数据点数: ${summary.dataPoints}`);
    doc.text(`测试时间: ${new Date(session.startTime).toLocaleString('zh-CN')}`);
    doc.moveDown(1);

    // 性能摘要
    doc.fontSize(14).fillColor('#0ff').text('性能摘要');
    doc.moveDown(0.5);

    const metrics = [
      { label: '平均 FPS', value: `${summary.fps.avg} fps`, sub: `范围 ${summary.fps.min}~${summary.fps.max}` },
      { label: '平均全局 CPU 使用率', value: `${summary.systemCpu.avg}%`, sub: `范围 ${summary.systemCpu.min}~${summary.systemCpu.max}%` },
      { label: '平均应用 CPU 使用率', value: `${summary.appCpu.avg}%`, sub: `范围 ${summary.appCpu.min}~${summary.appCpu.max}%` },
      { label: '平均 GPU 使用率', value: `${summary.gpu.avg}%`, sub: `范围 ${summary.gpu.min}~${summary.gpu.max}%` },
      { label: '平均内存 PSS', value: `${summary.memory.avg} MB`, sub: `峰值 ${summary.memory.max} MB` },
      { label: '平均温度', value: `${summary.temperature.avg}°C`, sub: `峰值 ${summary.temperature.max}°C` },
      { label: '电量消耗', value: `${summary.battery.drain}%`, sub: `从 ${summary.battery.start}% 到 ${summary.battery.end}%` },
      { label: '平均网络延迟', value: `${summary.network.avg} ms`, sub: `范围 ${summary.network.min}~${summary.network.max} ms` },
      { label: '平均卡顿率', value: `${summary.jank.avgRate}%`, sub: `最大值 ${summary.jank.maxRate}%` },
    ];

    for (const m of metrics) {
      doc.fontSize(11).fillColor('#0ff').text(m.label);
      doc.fontSize(16).fillColor('#fff').text(m.value);
      doc.fontSize(9).fillColor('#666').text(m.sub);
      doc.moveDown(0.3);
    }

    doc.moveDown(1);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#0ff').stroke();
    doc.moveDown(0.5);

    // 结论
    doc.fontSize(14).fillColor('#0ff').text('测试结论');
    doc.moveDown(0.5);
    doc.fontSize(10).fillColor('#ccc');

    let conclusion = '';
    if (summary.fps.avg >= 55) {
      conclusion += '帧率表现优秀，游戏运行流畅。';
    } else if (summary.fps.avg >= 30) {
      conclusion += '帧率表现一般，偶有卡顿。';
    } else {
      conclusion += '帧率偏低，存在明显卡顿问题。';
    }

    if (summary.memory.max > 2048) {
      conclusion += '内存占用较高，建议关注内存泄漏风险。';
    }
    if (summary.temperature.max > 45) {
      conclusion += '设备温度偏高，长时间游戏可能导致降频。';
    }
    if (summary.network.avg > 100) {
      conclusion += '网络延迟较高，可能影响在线游戏体验。';
    }
    if (summary.jank.avgRate > 10) {
      conclusion += '卡顿率偏高，建议优化渲染管线。';
    }

    doc.text(conclusion);

    doc.end();
    return pdfPromise;
  }
}

module.exports = ReportGenerator;
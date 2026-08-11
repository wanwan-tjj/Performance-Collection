"""Report generator for Excel and PDF export."""

import io
import math
import os
import time
from collections import OrderedDict
from datetime import datetime
from typing import Optional

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
from xml.sax.saxutils import escape

# Font path
_FONT_DIR = os.path.join(os.path.dirname(__file__), '..', 'fonts')
_FONT_PATH = os.path.join(_FONT_DIR, 'simhei.ttf')
_FONT_REGISTERED = False


class ReportGenerator:
    """Manages performance data sessions and generates Excel/PDF reports."""

    def __init__(self, max_sessions=50, max_points_per_session=36000, max_total_points=100000):
        self.data_sessions = OrderedDict()
        self.max_sessions = max_sessions
        self.max_points_per_session = max_points_per_session
        self.max_total_points = max_total_points
        self.active_session_id = None

    def set_active_session(self, session_id):
        self.active_session_id = session_id

    def delete_session(self, session_id):
        self.data_sessions.pop(session_id, None)
        if self.active_session_id == session_id:
            self.active_session_id = None

    def _oldest_inactive_session_id(self):
        return next((sid for sid in self.data_sessions if sid != self.active_session_id), None)

    def _total_points(self):
        return sum(len(session['data']) for session in self.data_sessions.values())

    def _enforce_limits(self):
        while len(self.data_sessions) > self.max_sessions:
            session_id = self._oldest_inactive_session_id()
            if session_id is None:
                break
            self.data_sessions.pop(session_id)
        while self._total_points() > self.max_total_points:
            session_id = self._oldest_inactive_session_id()
            if session_id is None:
                active = self.data_sessions.get(self.active_session_id)
                if not active or not active['data']:
                    break
                active['data'].pop(0)
                active['droppedDataPoints'] += 1
            else:
                self.data_sessions.pop(session_id)

    def create_session(self, session_id: str, session_info: dict):
        self.data_sessions[session_id] = {
            'info': session_info,
            'data': [],
            'startTime': int(time.time() * 1000),
            'droppedDataPoints': 0,
        }
        self._enforce_limits()

    def add_data(self, session_id: str, data_point: dict):
        session = self.data_sessions.get(session_id)
        if session:
            session['data'].append(data_point)
            if len(session['data']) > self.max_points_per_session:
                dropped = len(session['data']) - self.max_points_per_session
                del session['data'][:dropped]
                session['droppedDataPoints'] += dropped
            self._enforce_limits()

    def get_session(self, session_id: str) -> Optional[dict]:
        return self.data_sessions.get(session_id)

    def get_all_sessions(self) -> list:
        sessions = []
        for sid, session in self.data_sessions.items():
            data = session['data']
            sessions.append({
                'id': sid,
                **session['info'],
                'dataPoints': len(data),
                'droppedDataPoints': session.get('droppedDataPoints', 0),
                'startTime': session['startTime'],
                'duration': (data[-1]['timestamp'] - data[0]['timestamp']) / 1000 if data else 0,
            })
        return sessions

    def get_session_data(self, session_id: str) -> list:
        session = self.data_sessions.get(session_id)
        return session['data'] if session else []

    @staticmethod
    def _calc_stats(arr: list) -> dict:
        if not arr:
            return {'avg': 0, 'min': 0, 'max': 0, 'stdDev': 0}
        avg = sum(arr) / len(arr)
        variance = sum((x - avg) ** 2 for x in arr) / len(arr)
        return {
            'avg': round(avg, 2),
            'min': round(min(arr), 2),
            'max': round(max(arr), 2),
            'stdDev': round(math.sqrt(variance), 2),
        }

    @staticmethod
    def _metric_is_valid(data_point, metric):
        metrics = data_point.get('_meta', {}).get('metrics')
        if metrics is None or metric not in metrics:
            return True
        return metrics[metric].get('valid') is True

    def _metric_stats(self, data, metric, value_getter, value_filter=None):
        valid_points = [item for item in data if self._metric_is_valid(item, metric)]
        values = [value_getter(item) for item in valid_points]
        if value_filter:
            values = [value for value in values if value_filter(value)]
        stats = self._calc_stats(values)
        stats.update({
            'validSamples': len(valid_points),
            'invalidSamples': len(data) - len(valid_points),
            'availability': round(len(valid_points) / len(data) * 100, 2) if data else 0,
        })
        return stats, values

    def get_session_summary(self, session_id: str) -> Optional[dict]:
        session = self.data_sessions.get(session_id)
        if not session or not session['data']:
            return None

        data = session['data']
        fps_stats, fps_values = self._metric_stats(data, 'fps', lambda d: d.get('fps', {}).get('fps', 0) or 0)
        system_cpu_stats, system_cpu_values = self._metric_stats(data, 'cpu', lambda d: d.get('cpu', {}).get('system', 0) or 0)
        app_cpu_stats, app_cpu_values = self._metric_stats(data, 'cpu', lambda d: d.get('cpu', {}).get('app', 0) or 0)
        gpu_stats, gpu_values = self._metric_stats(data, 'gpu', lambda d: d.get('gpu', {}).get('usage', 0) or 0)
        memory_stats, mem_values = self._metric_stats(data, 'memory', lambda d: d.get('memory', {}).get('pss', 0) or 0)
        temperature_stats, temp_values = self._metric_stats(data, 'temperature', lambda d: d.get('temperature', {}).get('battery', 0))
        battery_stats, batt_values = self._metric_stats(data, 'battery', lambda d: d.get('battery', {}).get('level', 0))
        network_stats, net_values = self._metric_stats(data, 'network', lambda d: d.get('network', {}).get('latency', -1) or -1, lambda v: v > 0)
        jank_values = [d.get('fps', {}).get('jankRate', 0) or 0 for d in data if self._metric_is_valid(d, 'fps')]

        return {
            'sessionInfo': session['info'],
            'duration': round((data[-1]['timestamp'] - data[0]['timestamp']) / 1000),
            'dataPoints': len(data),
            'droppedDataPoints': session.get('droppedDataPoints', 0),
            'fps': fps_stats,
            'systemCpu': system_cpu_stats,
            'appCpu': app_cpu_stats,
            'gpu': gpu_stats,
            'memory': memory_stats,
            'temperature': temperature_stats,
            'battery': {
                **battery_stats,
                'start': batt_values[0] if batt_values else 0,
                'end': batt_values[-1] if batt_values else 0,
                'drain': round((batt_values[0] - batt_values[-1]) if batt_values else 0, 2),
            },
            'network': network_stats,
            'jank': {
                'avgRate': round(sum(jank_values) / len(jank_values), 2) if jank_values else 0,
                'maxRate': round(max(jank_values), 2) if jank_values else 0,
            },
        }

    def generate_excel(self, session_id: str) -> bytes:
        session = self.data_sessions.get(session_id)
        if not session:
            raise ValueError('Session not found')

        summary = self.get_session_summary(session_id)
        if not summary:
            raise ValueError('Session data is empty, cannot generate report')

        wb = Workbook()

        # --- Summary Sheet ---
        ws_summary = wb.active
        ws_summary.title = 'Performance Summary'

        header_font = Font(name='Arial', bold=True, color='FFFFFF', size=11)
        header_fill = PatternFill(start_color='1A1A2E', end_color='1A1A2E', fill_type='solid')
        header_align = Alignment(horizontal='center', vertical='center')

        headers = ['Metric', 'Average', 'Minimum', 'Maximum', 'Std Dev']
        for col, h in enumerate(headers, 1):
            cell = ws_summary.cell(row=1, column=col, value=h)
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = header_align

        ws_summary.column_dimensions['A'].width = 22
        ws_summary.column_dimensions['B'].width = 15
        ws_summary.column_dimensions['C'].width = 15
        ws_summary.column_dimensions['D'].width = 15
        ws_summary.column_dimensions['E'].width = 15

        rows = [
            ['Test Info', '', '', '', ''],
            ['Package Name', session['info'].get('packageName', ''), '', '', ''],
            ['Device Model', session['info'].get('deviceModel', ''), '', '', ''],
            ['Duration (s)', summary['duration'], '', '', ''],
            ['Data Points', summary['dataPoints'], '', '', ''],
            ['', '', '', '', ''],
            ['FPS (frames/s)', summary['fps']['avg'], summary['fps']['min'], summary['fps']['max'], summary['fps']['stdDev']],
            ['System CPU (%)', summary['systemCpu']['avg'], summary['systemCpu']['min'], summary['systemCpu']['max'], summary['systemCpu']['stdDev']],
            ['App CPU (%)', summary['appCpu']['avg'], summary['appCpu']['min'], summary['appCpu']['max'], summary['appCpu']['stdDev']],
            ['GPU (%)', summary['gpu']['avg'], summary['gpu']['min'], summary['gpu']['max'], summary['gpu']['stdDev']],
            ['Memory PSS (MB)', summary['memory']['avg'], summary['memory']['min'], summary['memory']['max'], summary['memory']['stdDev']],
            ['Temperature (°C)', summary['temperature']['avg'], summary['temperature']['min'], summary['temperature']['max'], summary['temperature']['stdDev']],
            ['Battery Drain (%)', summary['battery']['drain'], '', '', ''],
            ['Network Latency (ms)', summary['network']['avg'], summary['network']['min'], summary['network']['max'], summary['network']['stdDev']],
            ['Jank Rate (%)', summary['jank']['avgRate'], '', summary['jank']['maxRate'], ''],
        ]

        for r, row_data in enumerate(rows, 2):
            for c, val in enumerate(row_data, 1):
                ws_summary.cell(row=r, column=c, value=val)

        # --- Raw Data Sheet ---
        ws_data = wb.create_sheet('Raw Data')

        raw_headers = ['Time', 'FPS', 'Frame Time(ms)', 'System CPU(%)', 'App CPU(%)',
                       'GPU(%)', 'Memory PSS(MB)', 'Temperature(°C)', 'Battery(%)',
                       'Network Latency(ms)', 'Jank Rate(%)']
        for col, h in enumerate(raw_headers, 1):
            cell = ws_data.cell(row=1, column=col, value=h)
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = header_align

        ws_data.column_dimensions['A'].width = 25
        for c in 'BCDEFGHIJK':
            ws_data.column_dimensions[c].width = 16

        for i, d in enumerate(session['data'], 2):
            fps = d.get('fps', {}) or {}
            cpu = d.get('cpu', {}) or {}
            gpu = d.get('gpu', {}) or {}
            mem = d.get('memory', {}) or {}
            temp = d.get('temperature', {}) or {}
            batt = d.get('battery', {}) or {}
            net = d.get('network', {}) or {}

            ws_data.cell(row=i, column=1, value=d.get('time', ''))
            ws_data.cell(row=i, column=2, value=fps.get('fps', 0) or 0)
            ws_data.cell(row=i, column=3, value=fps.get('avgFrameTime', 0) or 0)
            ws_data.cell(row=i, column=4, value=cpu.get('system', 0) or 0)
            ws_data.cell(row=i, column=5, value=cpu.get('app', 0) or 0)
            ws_data.cell(row=i, column=6, value=gpu.get('usage', 0) or 0)
            ws_data.cell(row=i, column=7, value=mem.get('pss', 0) or 0)
            ws_data.cell(row=i, column=8, value=temp.get('cpu', 0) if temp else 0)
            ws_data.cell(row=i, column=9, value=batt.get('level', 0) if batt else 0)
            ws_data.cell(row=i, column=10, value=net.get('latency', -1) or -1)
            ws_data.cell(row=i, column=11, value=fps.get('jankRate', 0) or 0)

        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue()

    def generate_pdf(self, session_id: str) -> bytes:
        global _FONT_REGISTERED

        session = self.data_sessions.get(session_id)
        if not session:
            raise ValueError('Session not found')

        summary = self.get_session_summary(session_id)
        if not summary:
            raise ValueError('Session data is empty, cannot generate report')

        # Register Chinese font once
        if not _FONT_REGISTERED:
            if os.path.exists(_FONT_PATH):
                pdfmetrics.registerFont(TTFont('CJK', _FONT_PATH))
                _FONT_REGISTERED = True

        # ---- 科幻配色（与前端赛博朋克主题一致）----
        F = 'CJK' if _FONT_REGISTERED else 'Helvetica'
        BG = '#0a0f1e'
        PANEL = '#101a30'
        PANEL_ALT = '#0c1428'
        HERO = '#0d1730'
        CYAN = '#00f0ff'
        GREEN = '#00ff88'
        AMBER = '#ffcc00'
        RED = '#ff4466'
        TEXT_C = '#e6ecff'
        DIM_C = '#7a8bb0'
        GRID_C = '#16233f'
        BORDER_C = '#1d2f52'

        style_counter = {'n': 0}

        def para(text, size=10, color=DIM_C, bold=False, align=0, leading=None):
            style_counter['n'] += 1
            style = ParagraphStyle(
                f'p{style_counter["n"]}',
                fontName=F,
                fontSize=size,
                leading=leading or int(size * 1.4),
                alignment=align,
                textColor=colors.HexColor(color),
            )
            inner = f'<b>{escape(str(text))}</b>' if bold else escape(str(text))
            return Paragraph(f'<font face="{F}" size="{size}" color="{color}">{inner}</font>', style)

        def section_title(text, en=''):
            inner = f'<font face="{F}" size="14" color="{CYAN}"><b>{escape(text)}</b></font>'
            if en:
                inner += f' <font face="{F}" size="8" color="{DIM_C}">// {escape(en)}</font>'
            style_counter['n'] += 1
            return Paragraph(inner, ParagraphStyle(
                f'sec{style_counter["n"]}', fontName=F, fontSize=14, leading=20,
                spaceBefore=12, spaceAfter=8,
            ))

        def fps_color(v): return GREEN if v >= 55 else AMBER if v >= 30 else RED
        def cpu_color(v): return GREEN if v < 50 else AMBER if v < 70 else RED
        def temp_color(v): return GREEN if v <= 42 else AMBER if v <= 48 else RED
        def net_color(v): return GREEN if v <= 60 else AMBER if v <= 120 else RED
        def jank_color(v): return GREEN if v <= 5 else AMBER if v <= 10 else RED

        buf = io.BytesIO()
        doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=16*mm, rightMargin=16*mm,
                                topMargin=22*mm, bottomMargin=18*mm)
        story = []

        # ---------- 封面头部 ----------
        hero_inner = [
            para('G A M E S C O P E   ·   P E R F O R M A N C E   L A B', 9, CYAN),
            Spacer(1, 4),
            para('性能测试报告', 30, TEXT_C, bold=True),
            para('PERFORMANCE TEST REPORT', 10, DIM_C),
        ]
        hero = Table([[hero_inner]], colWidths=[doc.width])
        hero.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor(HERO)),
            ('BOX', (0, 0), (-1, -1), 1, colors.HexColor(BORDER_C)),
            ('LINEBEFORE', (0, 0), (0, -1), 3, colors.HexColor(CYAN)),
            ('LEFTPADDING', (0, 0), (-1, -1), 16),
            ('RIGHTPADDING', (0, 0), (-1, -1), 16),
            ('TOPPADDING', (0, 0), (-1, -1), 16),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 16),
        ]))
        story.append(hero)

        divider = Table([['']], colWidths=[doc.width], rowHeights=[3])
        divider.setStyle(TableStyle([('BACKGROUND', (0, 0), (-1, -1), colors.HexColor(CYAN))]))
        story.append(Spacer(1, 10))
        story.append(divider)
        story.append(Spacer(1, 6))

        # ---------- 测试信息 ----------
        story.append(section_title('测试信息', 'TEST INFO'))
        info = session['info']
        start_dt = datetime.fromtimestamp(session['startTime'] / 1000).strftime('%Y-%m-%d %H:%M:%S')
        platform_label = 'Android' if info.get('platform') == 'android' else 'iOS' if info.get('platform') == 'ios' else 'N/A'
        device = f"{info.get('deviceBrand', '')} {info.get('deviceModel', '')}".strip() or 'N/A'

        def info_cell(label, value):
            return [para(label, 8, DIM_C), para(value, 12, TEXT_C, bold=True)]

        info_data = [
            [info_cell('游戏包名 PACKAGE', info.get('packageName', 'N/A')), info_cell('设备型号 DEVICE', device)],
            [info_cell('平台 PLATFORM', platform_label), info_cell('采集时长 DURATION', f'{summary["duration"]} 秒')],
            [info_cell('数据点数 SAMPLES', f'{summary["dataPoints"]} 个'), info_cell('开始时间 TIME', start_dt)],
        ]
        info_table = Table(info_data, colWidths=[doc.width / 2, doc.width / 2])
        info_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor(PANEL)),
            ('BOX', (0, 0), (-1, -1), 1, colors.HexColor(BORDER_C)),
            ('GRID', (0, 0), (-1, -1), 0.6, colors.HexColor(GRID_C)),
            ('LEFTPADDING', (0, 0), (-1, -1), 12),
            ('RIGHTPADDING', (0, 0), (-1, -1), 12),
            ('TOPPADDING', (0, 0), (-1, -1), 8),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
        ]))
        story.append(info_table)

        # ---------- 性能概览 ----------
        story.append(section_title('性能概览', 'PERFORMANCE SUMMARY'))

        summary_data = [[
            para('指标', 9, CYAN, bold=True),
            para('平均', 9, CYAN, bold=True),
            para('最低', 9, CYAN, bold=True),
            para('最高', 9, CYAN, bold=True),
            para('标准差', 9, CYAN, bold=True),
        ]]

        def add_metric(label, stats, color):
            summary_data.append([
                para(label, 9, TEXT_C),
                para(f'{stats["avg"]}', 10, color, bold=True),
                para(f'{stats["min"]}', 9, DIM_C),
                para(f'{stats["max"]}', 9, DIM_C),
                para(f'{stats["stdDev"]}', 9, DIM_C),
            ])

        add_metric('FPS 平均帧率 (帧/秒)', summary['fps'], fps_color(summary['fps']['avg']))
        add_metric('系统 CPU 使用率 (%)', summary['systemCpu'], cpu_color(summary['systemCpu']['avg']))
        add_metric('应用 CPU 使用率 (%)', summary['appCpu'], cpu_color(summary['appCpu']['avg']))
        add_metric('GPU 使用率 (%)', summary['gpu'], cpu_color(summary['gpu']['avg']))
        add_metric('内存 PSS (MB)', summary['memory'], cpu_color(summary['memory']['avg'] / 1024))
        add_metric('温度 (°C)', summary['temperature'], temp_color(summary['temperature']['max']))
        add_metric('网络延迟 (ms)', summary['network'], net_color(summary['network']['avg']))
        add_metric('电量消耗 (%)', {'avg': summary['battery']['drain'], 'min': 0, 'max': 0, 'stdDev': 0}, AMBER)
        summary_data.append([
            para('卡顿率 (%)', 9, TEXT_C),
            para(f'{summary["jank"]["avgRate"]}', 10, jank_color(summary['jank']['avgRate']), bold=True),
            para('--', 9, DIM_C),
            para(f'{summary["jank"]["maxRate"]}', 9, DIM_C),
            para('--', 9, DIM_C),
        ])

        summary_table = Table(summary_data, colWidths=[150, 90, 88, 88, 88], repeatRows=1)
        summary_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor(HERO)),
            ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.HexColor(PANEL), colors.HexColor(PANEL_ALT)]),
            ('GRID', (0, 0), (-1, -1), 0.6, colors.HexColor(GRID_C)),
            ('BOX', (0, 0), (-1, -1), 1, colors.HexColor(BORDER_C)),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('LEFTPADDING', (0, 0), (-1, -1), 8),
            ('RIGHTPADDING', (0, 0), (-1, -1), 8),
            ('TOPPADDING', (0, 0), (-1, -1), 7),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 7),
        ]))
        story.append(summary_table)

        # ---------- 关键指标 HUD ----------
        story.append(section_title('关键指标', 'KEY METRICS'))

        def card(label, value, color, sub):
            return [
                para(label, 8, DIM_C),
                Spacer(1, 4),
                para(value, 20, color, bold=True),
                Spacer(1, 2),
                para(sub, 8, DIM_C),
            ]

        cards = [
            card('平均帧率 AVG FPS', f"{summary['fps']['avg']}", fps_color(summary['fps']['avg']),
                 f"MIN {summary['fps']['min']} · MAX {summary['fps']['max']}"),
            card('应用 CPU AVG APP CPU', f"{summary['appCpu']['avg']}%", cpu_color(summary['appCpu']['avg']),
                 f"MIN {summary['appCpu']['min']}% · MAX {summary['appCpu']['max']}%"),
            card('GPU 使用率 AVG GPU', f"{summary['gpu']['avg']}%", cpu_color(summary['gpu']['avg']),
                 f"MIN {summary['gpu']['min']}% · MAX {summary['gpu']['max']}%"),
            card('峰值温度 MAX TEMP', f"{summary['temperature']['max']}°C", temp_color(summary['temperature']['max']),
                 f"平均 {summary['temperature']['avg']}°C"),
            card('网络延迟 AVG LATENCY', f"{summary['network']['avg']} ms", net_color(summary['network']['avg']),
                 f"MIN {summary['network']['min']} · MAX {summary['network']['max']} ms"),
            card('卡顿率 AVG JANK', f"{summary['jank']['avgRate']}%", jank_color(summary['jank']['avgRate']),
                 f"峰值 {summary['jank']['maxRate']}%"),
        ]
        cards_table = Table(
            [[cards[0], cards[1], cards[2]], [cards[3], cards[4], cards[5]]],
            colWidths=[doc.width / 3] * 3,
        )
        cards_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor(PANEL)),
            ('GRID', (0, 0), (-1, -1), 1, colors.HexColor(BORDER_C)),
            ('BOX', (0, 0), (-1, -1), 1, colors.HexColor(BORDER_C)),
            ('LEFTPADDING', (0, 0), (-1, -1), 10),
            ('RIGHTPADDING', (0, 0), (-1, -1), 10),
            ('TOPPADDING', (0, 0), (-1, -1), 10),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 10),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ]))
        story.append(cards_table)

        # ---------- 测试结论 ----------
        story.append(section_title('测试结论', 'CONCLUSION'))

        conclusion = ''
        fps_avg = summary['fps']['avg']
        if fps_avg >= 55:
            conclusion += '帧率表现优秀，游戏运行流畅。'
        elif fps_avg >= 30:
            conclusion += '帧率表现一般，偶有卡顿。'
        else:
            conclusion += '帧率偏低，卡顿问题明显。'

        if summary['memory']['max'] > 2048:
            conclusion += '内存占用偏高，需关注内存泄漏风险。'
        if summary['temperature']['max'] > 45:
            conclusion += '设备温度偏高，长时间游戏可能触发降频。'
        if summary['network']['avg'] > 100:
            conclusion += '网络延迟偏高，可能影响联机体验。'
        if summary['jank']['avgRate'] > 10:
            conclusion += '卡顿率偏高，建议优化渲染管线。'

        if not conclusion:
            conclusion = '整体性能在可接受范围内，未发现明显问题。'

        concl = Table([[[para(conclusion, 10, TEXT_C, leading=16)]]], colWidths=[doc.width])
        concl.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor(PANEL)),
            ('BOX', (0, 0), (-1, -1), 1, colors.HexColor(BORDER_C)),
            ('LINEBEFORE', (0, 0), (0, -1), 3, colors.HexColor(AMBER)),
            ('LEFTPADDING', (0, 0), (-1, -1), 12),
            ('RIGHTPADDING', (0, 0), (-1, -1), 12),
            ('TOPPADDING', (0, 0), (-1, -1), 10),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 10),
        ]))
        story.append(concl)

        # ---------- 每页背景（深色底 + 网格 + 页眉页脚）----------
        def _background(canvas, docobj):
            canvas.saveState()
            w, h = A4
            canvas.setFillColor(colors.HexColor(BG))
            canvas.rect(0, 0, w, h, stroke=0, fill=1)
            canvas.setStrokeColor(colors.HexColor(GRID_C))
            canvas.setLineWidth(0.4)
            for x in range(0, int(w), 21):
                canvas.line(x, 0, x, h)
            for y in range(0, int(h), 21):
                canvas.line(0, y, w, y)
            canvas.setStrokeColor(colors.HexColor(CYAN))
            canvas.setLineWidth(2)
            canvas.line(0, h - 4 * mm, w, h - 4 * mm)
            canvas.setFillColor(colors.HexColor(DIM_C))
            canvas.setFont(F, 8)
            footer_left = 'GameScope 性能采集系统 · 深色科幻报告' if _FONT_REGISTERED else 'GameScope Performance Lab'
            canvas.drawString(16 * mm, 11 * mm, footer_left)
            canvas.drawRightString(w - 16 * mm, 11 * mm, f'第 {docobj.page} 页')
            canvas.restoreState()

        doc.build(story, onFirstPage=_background, onLaterPages=_background)
        return buf.getvalue()
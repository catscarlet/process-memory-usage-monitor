const fs = require('fs');
const path = require('path');
const {execSync, spawn} = require('child_process');
const notifier = require('node-notifier');

const CONFIG_PATH = path.join(__dirname, 'config.csv');
const iconPath = path.join(__dirname, 'process-memory-usage-monitor-icon.png');
const LOG_DIR = path.join(__dirname, 'logs');
const CHECK_INTERVAL_MS = 60 * 1000;

const LOCALES = {
    'zh-CN': {
        monitorStart: '内存监控启动，每分钟检查一次，配置：',
        checkMoment: '[检查时刻]',
        configNotFound: '未找到 config.csv，',
        winAutoGenTip: 'Windows 平台，已自动生成默认配置：explorer.exe,500M',
        linuxAutoGenTip: 'Linux 平台，已自动生成默认配置：cinnamon,1G',
        noPresetTip: '当前平台无预设，生成空模板，请手动填写',
        loadConfigComplete: '\n==== 加载 config.csv 完成 ====',
        readRuleCount: '共读取 {count} 条监控规则：',
        configItemLine: '- 进程：{procName}，阈值：{limit}',
        configEndSep: '==============================\n',
        alertPrefix: '[警告]',
        memoryOverTitle: '内存超限警告',
        memoryOverMsg: '进程 {procName} {pids}{pidCountTip} 总内存 {totalMem} 超过阈值 {limitMem}',
        procStatusLine: '[状态] 进程：{procName} PIDs:{pids}{pidCountTip} 当前内存:{totalMem} 阈值:{limitMem}',
        procNotFound: '[状态] 进程：{procName} 未找到运行实例 阈值:{limitMem}',
        pidCountSuffix: ' 共{num}个进程',
        notifyError: '[通知错误] node-notifier 通知失败：',
        notifyFallbackPs: '[通知] 切换到 PowerShell 兜底弹窗',
        notifyFallbackPsFail: '[通知错误] PowerShell 兜底也失败：',
        linuxNotifySendFail: '[Linux notify-send 失败]',
        checkError: '检查出错：',
        invalidThreshold: '无效阈值: {str}',
    },
    'en-US': {
        monitorStart: 'Memory monitor started, check every minute, config:',
        checkMoment: '[Check Time]',
        configNotFound: 'config.csv not found, ',
        winAutoGenTip: 'Windows platform, default config generated: explorer.exe,500M',
        linuxAutoGenTip: 'Linux platform, default config generated: cinnamon,1G',
        noPresetTip: 'No preset for current platform, empty template created, please edit manually',
        loadConfigComplete: '\n==== config.csv loaded ====',
        readRuleCount: 'Total {count} monitor rules loaded:',
        configItemLine: '- Process: {procName}, threshold: {limit}',
        configEndSep: '==============================\n',
        alertPrefix: '[ALERT]',
        memoryOverTitle: 'Memory Limit Alert',
        memoryOverMsg: 'Process {procName} {pids}{pidCountTip} total memory {totalMem} exceeds threshold {limitMem}',
        procStatusLine: '[STATUS] Process:{procName} PIDs:{pids}{pidCountTip} Mem:{totalMem} Threshold:{limitMem}',
        procNotFound: '[STATUS] Process:{procName} not running, Threshold:{limitMem}',
        pidCountSuffix: ' total {num} processes',
        notifyError: '[Notify Error] node-notifier notify failed: ',
        notifyFallbackPs: '[Notify] fallback to PowerShell toast',
        notifyFallbackPsFail: '[Notify Error] PowerShell fallback also failed: ',
        linuxNotifySendFail: '[Linux notify-send failed]',
        checkError: 'Check error: ',
        invalidThreshold: 'Invalid threshold: {str}',
    },
};

let CURRENT_LOCALE;

if (Object.hasOwn(process.env, 'LANGUAGE')) {
    CURRENT_LOCALE = posixToBcp47(process.env.LANGUAGE);
} else {
    CURRENT_LOCALE = 'zh-CN';
}

console.log('CURRENT_LOCALE:');
console.log(CURRENT_LOCALE);

let localeDict;

if (Object.hasOwn(LOCALES, CURRENT_LOCALE)) {
    localeDict = LOCALES[CURRENT_LOCALE];
} else {
    localeDict = LOCALES['zh-CN'];
}

console.log('localeDict:');
console.log(localeDict);

function posixToBcp47(posixLocale) {
    if (typeof posixLocale !== 'string') {
        throw new TypeError('posixLocale must be a string');
    }

    const base = posixLocale.split('.')[0];
    const withoutModifier = base.split('@')[0];

    const bcp47 = withoutModifier.replace(/_/g, '-');

    return bcp47;
}

function t(key, params = {}) {
    let text;
    if (Object.hasOwn(localeDict, key)) {
        text = localeDict[key];
    } else {
        text = key;
    }

    for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp(`{${k}}`, 'g'), String(v));
    }
    return text;
}

/**
 * 统一平台判断函数：返回对应平台默认配置行
 */
function getDefaultConfigLine() {
    const platform = process.platform;
    if (platform === 'win32') {
        return {
            line: 'explorer.exe,500M\n',
            tip: t('winAutoGenTip'),
        };
    } else if (platform === 'linux') {
        return {
            line: 'cinnamon,1G\n',
            tip: t('linuxAutoGenTip'),
        };
    } else {
        return {
            line: '# 请自行添加进程配置，格式：进程名,阈值\n',
            tip: t('noPresetTip'),
        };
    }
}

function parseMemoryLimit(str) {
    const s = str.trim().toUpperCase();
    const match = s.match(/^(\d+\.?\d*)([GMK])?$/);
    if (!match) {throw new Error(t('invalidThreshold', {str}));}
    const num = parseFloat(match[1]);
    const unit = match[2];
    const map = {K: 1024, M: 1024 * 1024, G: 1024 * 1024 * 1024};
    return unit ? num * map[unit] : num;
}

/**
 * 仅用于警告展示格式化
 * <1024 → 字节
 * >=1024 且 <1024*1024 → K
 * >=1024*1024 → M
 * 不使用G
 */
function formatMemoryForWarning(bytes) {
    if (bytes < 1024) {
        return `${bytes.toFixed(2)} B`;
    } else if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(2)} K`;
    } else {
        return `${(bytes / (1024 * 1024)).toFixed(2)} M`;
    }
}

function loadConfig() {
    if (!fs.existsSync(CONFIG_PATH)) {
        const defaultInfo = getDefaultConfigLine();
        fs.writeFileSync(CONFIG_PATH, defaultInfo.line, 'utf8');
        console.log(t('configNotFound') + defaultInfo.tip);
    }
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const lines = raw.split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#'));
    const rules = lines.map(line => {
        const [procName, limitStr] = line.split(',').map(x => x.trim());
        return {procName, limitBytes: parseMemoryLimit(limitStr)};
    });


    console.log(t('loadConfigComplete'));
    console.log(t('readRuleCount', {count: rules.length}));
    for (const r of rules) {
        console.log(t('configItemLine', {procName: r.procName, limit: formatMemoryForWarning(r.limitBytes)}));
    }
    console.log(t('configEndSep'));

    return rules;
}

function getLogFile() {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, {recursive: true});
    const d = new Date().toISOString().split('T')[0];
    return path.join(LOG_DIR, `${d}.csv`);
}

function appendLog(procName, pid, memBytes, limitBytes, isAlert) {
    const logFile = getLogFile();
    const time = new Date().toISOString();
    const row = `${time},${procName},${pid || 'N/A'},${memBytes},${limitBytes},${isAlert ? 'ALERT' : 'OK'}`;
    fs.appendFileSync(logFile, row);
}

async function getProcessList() {
    const platform = process.platform;
    const list = [];
    if (platform === 'win32') {
        const out = execSync('tasklist /nh /fo csv', {encoding: 'utf8'});
        const rows = out.trim().split(/\r?\n/);
        for (const r of rows) {
            const parts = r.match(/"([^"]+)","([^"]+)","[^"]+","[^"]+","([^"]+)"/);
            if (!parts) continue;
            const name = parts[1];
            const pid = parts[2];
            const memStr = parts[3].replace(/[ ,K]/g, '');
            const memBytes = parseInt(memStr, 10) * 1024;
            list.push({name, pid, memBytes});
        }
    } else if (platform === 'linux') {
        const out = execSync('ps -e -o comm,pid,rss --no-headers', {encoding: 'utf8'});
        const rows = out.trim().split('\n');
        for (const r of rows) {
            const cols = r.trim().split(/\s+/);
            if (cols.length < 3) continue;
            const name = cols[0];
            const pid = cols[1];
            const rssKb = parseInt(cols[2], 10);
            const memBytes = rssKb * 1024;
            list.push({name, pid, memBytes});
        }
    }
    return list;
}

function sendAlert(title, message) {
    notifier.notify(
      {
        title: title,
        message: message,
        appID: 'MemoryMonitor',
        icon: fs.existsSync(iconPath) ? iconPath : undefined,
    },
      (err, resp) => {
        if (err) {
            console.log(t('notifyError'), err.message);
            // Windows 兜底
            if (process.platform === 'win32') {
                try {
                    const psCmd = `
                        [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
                        $template = [Windows.UI.Notifications.ToastText02]
                        $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent($template)
                        $textNodes = $xml.GetElementsByTagName("text")
                        $textNodes[0].AppendChild($xml.CreateTextNode("${title}")) | Out-Null
                        $textNodes[1].AppendChild($xml.CreateTextNode("${message}")) | Out-Null
                        $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
                        [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("MemoryMonitor").Show($toast)
                    `;
                    spawn('powershell', ['-Command', psCmd]);
                    console.log(t('notifyFallbackPs'));
                } catch (psErr) {
                    console.log(t('notifyFallbackPsFail'), psErr.message);
                }
            }
        }
    });

    if (process.platform === 'linux') {
        try {
            spawn('notify-send', [title, message]);
        } catch (e) {
            console.log(t('linuxNotifySendFail'), e.message);
        }
    }
}


async function runCheck() {
    // 新增：每次检查先打印当前本地时间
    const now = new Date();
    console.log(`${t('checkMoment')} ${now.toLocaleString()}`);
    try {
        const rules = loadConfig();
        const procs = await getProcessList();

        const groupMap = new Map();
        for (const p of procs) {
            const key = p.name.toLowerCase();
            if (!groupMap.has(key)) {
                groupMap.set(key, {
                    origName: p.name,
                    totalMem: 0,
                    pids: [],
                });
            }
            const g = groupMap.get(key);
            g.totalMem += p.memBytes;
            g.pids.push(p.pid);
        }

        for (const rule of rules) {
            const ruleKey = rule.procName.toLowerCase();
            const group = groupMap.get(ruleKey);
            const limitStr = formatMemoryForWarning(rule.limitBytes);
            if (!group) {
                appendLog(rule.procName, null, 0, rule.limitBytes, false);
                continue;
            }

            const pidDisplay = `(${group.pids.join(',')})`;
            const pidCount = group.pids.length;
            const pidCountTip = pidCount > 1 ? t('pidCountSuffix', {num: pidCount}) : '';
            const totalMem = group.totalMem;
            const memStr = formatMemoryForWarning(totalMem);
            const isOver = totalMem > rule.limitBytes;

            console.log(t('procStatusLine', {
                procName: rule.procName,
                pids: pidDisplay,
                pidCountTip,
                totalMem: memStr,
                limitMem: limitStr,
            }));

            appendLog(rule.procName, pidDisplay, totalMem, rule.limitBytes, isOver);

            if (isOver) {
                const msg = t('memoryOverMsg', {
                    procName: rule.procName,
                    pids: pidDisplay,
                    pidCountTip,
                    totalMem: formatMemoryForWarning(totalMem),
                    limitMem: formatMemoryForWarning(rule.limitBytes),
                });
                console.log(t('alertPrefix'), msg);
                sendAlert(t('memoryOverTitle'), msg);
            }
        }

    } catch (err) {
        console.error(t('checkError'), err.message);
    }
}

async function main() {
    console.log(t('monitorStart'), CONFIG_PATH);
    await runCheck();
    setInterval(runCheck, CHECK_INTERVAL_MS);
}

main().catch(e => console.error(e));

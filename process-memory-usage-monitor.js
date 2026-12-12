const fs = require('fs');
const path = require('path');
const {execSync, spawn} = require('child_process');
const notifier = require('node-notifier');

const CONFIG_PATH = path.join(__dirname, 'config.csv');
const iconPath = path.join(__dirname, 'process-memory-usage-monitor-icon.png');
const LOG_DIR = path.join(__dirname, 'logs');
const CHECK_INTERVAL_MS = 60 * 1000;

/**
 * 统一平台判断函数：返回对应平台默认配置行
 */
function getDefaultConfigLine() {
    const platform = process.platform;
    if (platform === 'win32') {
        return {
            line: 'explorer.exe,500M\n',
            tip: 'Windows 平台，已自动生成默认配置：explorer.exe,500M',
        };
    } else if (platform === 'linux') {
        return {
            line: 'cinnamon,1G\n',
            tip: 'Linux 平台，已自动生成默认配置：cinnamon,1G',
        };
    } else {
        return {
            line: '# 请自行添加进程配置，格式：进程名,阈值\n',
            tip: '当前平台无预设，生成空模板，请手动填写',
        };
    }
}

function parseMemoryLimit(str) {
    const s = str.trim().toUpperCase();
    const match = s.match(/^(\d+\.?\d*)([GMK])?$/);
    if (!match) throw new Error(`无效阈值: ${str}`);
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
        console.log('未找到 config.csv，' + defaultInfo.tip);
    }
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const lines = raw.split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#'));
    const rules = lines.map(line => {
        const [procName, limitStr] = line.split(',').map(x => x.trim());
        return {procName, limitBytes: parseMemoryLimit(limitStr)};
    });

    // 新增：启动打印配置信息
    console.log('\n==== 加载 config.csv 完成 ====');
    console.log(`共读取 ${rules.length} 条监控规则：`);
    for (const r of rules) {
        console.log(`- 进程：${r.procName}，阈值：${formatMemoryForWarning(r.limitBytes)}`);
    }
    console.log('==============================\n');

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
    const row = `${time},${procName},${pid || 'N/A'},${memBytes},${limitBytes},${isAlert ? 'ALERT' : 'OK'}
`;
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
            console.log('[通知错误] node-notifier 通知失败：', err.message);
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
                    console.log('[通知] 切换到 PowerShell 兜底弹窗');
                } catch (psErr) {
                    console.log('[通知错误] PowerShell 兜底也失败：', psErr.message);
                }
            }
        } else {
            //console.log('[通知] 发送成功');
        }
    }
    );

    if (process.platform === 'linux') {
        try {
            spawn('notify-send', [title, message]);
        } catch (e) {
            console.log('[Linux notify-send 失败]', e.message);
        }
    }
}


async function runCheck() {
    // 新增：每次检查先打印当前本地时间
    const now = new Date();
    console.log(`
[检查时刻] ${now.toLocaleString()}`);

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

            if (!group) {
                appendLog(rule.procName, null, 0, rule.limitBytes, false);
                continue;
            }

            const pidDisplay = `(${group.pids.join(',')})`;
            const totalMem = group.totalMem;
            const isOver = totalMem > rule.limitBytes;

            appendLog(rule.procName, pidDisplay, totalMem, rule.limitBytes, isOver);

            if (isOver) {
                const msg = `进程 ${rule.procName} ${pidDisplay} 总内存 ${formatMemoryForWarning(totalMem)} 超过阈值 ${formatMemoryForWarning(rule.limitBytes)}`;
                console.log('[ALERT]', msg);
                sendAlert('内存超限警告', msg);
            }
        }

    } catch (err) {
        console.error('检查出错：', err.message);
    }
}

async function main() {
    console.log('内存监控启动，每分钟检查一次，配置：', CONFIG_PATH);
    await runCheck();
    setInterval(runCheck, CHECK_INTERVAL_MS);
}

main().catch(e => console.error(e));

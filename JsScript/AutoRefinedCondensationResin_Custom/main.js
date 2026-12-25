// 识图资料
const confirmRo = RecognitionObject.TemplateMatch(file.ReadImageMatSync("assets/RecognitionObject/confirm.png"));
const CondensedResin = RecognitionObject.TemplateMatch(file.ReadImageMatSync("assets/RecognitionObject/Condensed_Resin.png"));
const Clear = RecognitionObject.TemplateMatch(file.ReadImageMatSync("assets/RecognitionObject/Clear.png"));
// 【自用新增】数量滑块「−」按钮模板
// 只在下面 minusRoi 这个小范围内查找（面板位置固定），避免全屏误匹配；
// 模板取自按钮内部的米色圆 + 深色横杠，不含半透明面板背景，抗场景变化。
const minusRo = RecognitionObject.TemplateMatch(
    file.ReadImageMatSync("assets/RecognitionObject/Minus.png"),
    1035, 635, 85, 75);
minusRo.threshold = 0.8;

// 【自用新增】合成面板 UI 参数（基准 1920x1080，BGI 按游戏实际分辨率自动缩放点击）
const UI = {
    minusX: 1075, minusY: 671,      // 数量滑块「−」按钮圆心（实测：模板匹配 SAD=0）
    minusClicks: 15,                // 连点「−」次数：到下限后继续点无副作用，宁多勿少
    clickInterval: 130,             // 连点间隔 ms
    panelTimeoutMs: 3000,           // 等合成面板就绪的上限
    panelPollMs: 300,               // 轮询间隔
    craftResultWaitMs: 3000,        // 点完「合成」后等成功提示
    okBtnX: 975, okBtnY: 900,       // 成功提示上的确认按钮
    afterCraftWaitMs: 1200,         // 关掉成功提示后，等面板恢复
    countRoi: { x: 1505, y: 640, w: 100, h: 60 },  // 数量数值槽位，仅用于 OCR 诊断日志
};

// 读取配置文件
let location = settings.location;

// 【自用新增】合成数量 = 「合成 1 个」原语要跑几轮，取 0~5：
//   0 = 不合成（脚本直接结束，连传送都不做）；1~5 = 原语循环 N 次。
// 设置项是下拉选择，正常只会是 "0"~"5"；这里仍做一次夹取，兼容旧配置里残留的 input-text 值。
const CRAFT_COUNT_MIN = 0;
const CRAFT_COUNT_MAX = 5;

/**
 * 把设置里的合成数量规整到 0~5
 * @param {*} raw settings.craftCount
 * @returns {number} 0~5 的整数
 */
function normalizeCraftCount(raw) {
    const n = parseInt(raw, 10);
    if (isNaN(n)) {
        log.warn(`[自用] 合成数量「${raw}」无法解析，按默认 1 处理`);
        return 1;
    }
    if (n < CRAFT_COUNT_MIN) {
        log.warn(`[自用] 合成数量 ${n} 小于下限，已按 ${CRAFT_COUNT_MIN}（不合成）处理`);
        return CRAFT_COUNT_MIN;
    }
    if (n > CRAFT_COUNT_MAX) {
        log.warn(`[自用] 合成数量 ${n} 超过上限，已夹取为 ${CRAFT_COUNT_MAX}`);
        return CRAFT_COUNT_MAX;
    }
    return n;
}

const craftCount = normalizeCraftCount(settings.craftCount);
// 【自用新增】调试模式：原语跑到「点合成」之前就停，合成界面保持打开
const debugMode = !!settings.debugMode;

/**
 * 根据星期配置判断是否运行脚本
 * @param {Array} weekSelection - 用户选择的星期数组
 * @returns {boolean} 是否符合运行条件
 */
function shouldRunByWeekConfig(weekSelection) {
    const weekDays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

    // 检查配置是否为空
    if (!Array.isArray(weekSelection) || weekSelection.length === 0) {
        return false;
    }

    // 取得调整后的星期（0-6，0=星期日）
    const getAdjustedDayOfWeek = () => {
        const now = new Date();
        let dayOfWeek = now.getDay(); // 0-6
        const hours = now.getHours();

        // 凌晨 00:00~04:00 视为前一天
        if (hours < 4) {
            dayOfWeek = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
            log.info(`当前时间 ${now.getHours()}:${now.getMinutes()}，视为前一天（${weekDays[dayOfWeek]}）`);
        } else {
            log.info(`当前时间 ${now.getHours()}:${now.getMinutes()}，使用当天（${weekDays[dayOfWeek]}）`);
        }

        return dayOfWeek;
    };

    const adjustedDayOfWeek = getAdjustedDayOfWeek();
    const currentChineseDay = weekDays[adjustedDayOfWeek];

    // 检查是否在允许的星期范围内
    const shouldRun = weekSelection.includes(currentChineseDay);
    return shouldRun;
}

// 执行路径
async function AutoPath(locationName) {
    try {
        let filePath = `assets/Pathing/${locationName}.json`;
        await pathingScript.runFile(filePath);
        return true;
    } catch (error) {
        log.error(`执行 ${locationName} 路径时发生错误`);
        log.error(error.message);
    }

    return false;
}

/**
 * 【自用新增】截一张图做一次识别，用完立刻释放
 * @param {*} ro 识别对象
 * @returns {*} 识别结果（异常时返回 null）
 */
function findOnce(ro) {
    let ra = null;
    try {
        ra = captureGameRegion();
        return ra.find(ro);
    } catch (e) {
        log.warn(`识别异常：${e.message}`);
        return null;
    } finally {
        if (ra) ra.dispose();
    }
}

/**
 * 【自用新增】画面上是否能看到合成面板的「合成」按钮
 * @returns {boolean}
 */
function isCraftButtonVisible() {
    const res = findOnce(confirmRo);
    return !!(res && res.isExist());
}

/**
 * 【自用新增】数量滑块「−」按钮是否处于可点击（未变灰）状态
 * 到下限后「−」会变灰、匹配不上，可用来旁证「数量已经是最小值」
 * @returns {boolean}
 */
function isMinusButtonEnabled() {
    const res = findOnce(minusRo);
    return !!(res && res.isExist());
}

/**
 * 【自用新增】等合成面板就绪（能在画面上找到「合成」按钮）
 * @returns {Promise<boolean>}
 */
async function waitForCraftPanel() {
    const times = Math.max(1, Math.ceil(UI.panelTimeoutMs / UI.panelPollMs));
    for (let i = 0; i < times; i++) {
        if (isCraftButtonVisible()) return true;
        await sleep(UI.panelPollMs);
    }
    return false;
}

/**
 * 【自用新增】OCR 数量数值槽位，仅用于诊断日志（不参与判断）
 */
function logCraftCountByOcr() {
    try {
        const roi = UI.countRoi;
        const ra = captureGameRegion();
        const resList = ra.findMulti(RecognitionObject.ocr(roi.x, roi.y, roi.w, roi.h));
        ra.dispose();
        const texts = [];
        for (let i = 0; i < resList.count; i++) {
            texts.push(resList[i].text);
        }
        log.info(`[合成数量] 数值槽位 OCR：${texts.length ? texts.join(" / ") : "（未识别到文字）"}`);
    } catch (e) {
        log.warn(`[合成数量] OCR 诊断失败：${e.message}`);
    }
}

/**
 * 【自用新增】把合成数量压到最小值（=1）
 *
 * 做法：数量滑块的下限就是 1，到达下限后继续点「−」不会产生任何副作用
 * （按钮会变灰、点击被忽略），所以「连点一段时间」即可稳妥地把数量压到 1，
 * 不依赖 OCR 校验 —— 这就是「合成一个」原语能成立的关键。
 */
async function reduceCraftCountToOne() {
    for (let i = 0; i < UI.minusClicks; i++) {
        click(UI.minusX, UI.minusY);
        await sleep(UI.clickInterval);
    }
    await sleep(400);
}

/**
 * 【自用新增】操作原语：在合成面板上「合成 1 个浓缩树脂」
 *
 * ① 等合成面板就绪 → ② 连点「−」把数量压到 1 → ③ 点一次「合成」→ ④ 关掉成功提示
 * 想要合成 N 个，就重复调用这个原语 N 次。
 *
 * @param {number} round 第几轮（仅用于日志）
 * @param {number} total 总共几轮（仅用于日志）
 * @returns {Promise<boolean>} true = 完成了 1 次合成；false = 没能点到「合成」（面板未就绪 / 找不到按钮 / 调试模式）
 */
async function craftOne(round, total) {
    const tag = `[合成 ${round}/${total}]`;

    // ① 等合成面板就绪：没就绪就不动数量控件，避免误点到大世界
    if (!(await waitForCraftPanel())) {
        log.error(`${tag} 合成面板未就绪，放弃本轮`);
        return false;
    }

    // ② 把数量压到最小值 1
    log.info(`${tag} 连点「−」×${UI.minusClicks}，把数量压到最小值 1（坐标 ${UI.minusX},${UI.minusY}）`);
    await reduceCraftCountToOne();

    if (round === 1 || debugMode) {
        if (isMinusButtonEnabled()) {
            log.info(`${tag} 提示：连点后「−」模板仍能命中。若「−」在最小值时依旧是米色可点样式，属正常现象；`
                + `只有当你看到数量并没有降到 1 时，才需要核对 UI.minusX/minusY 是否匹配当前分辨率`);
        }
        logCraftCountByOcr();
    }

    // ③ 找到「合成」按钮并点击（一次交易，只合成 1 个）
    const confirm = findOnce(confirmRo);
    if (!confirm || !confirm.isExist()) {
        log.error(`${tag} 未识别到合成按钮（confirm.png），放弃本轮`);
        return false;
    }
    if (debugMode) {
        log.warn(`🚧 ${tag} [调试模式] 已跳过点击「合成」——面板保持打开，请自行核对数量，核对完按 ESC 退出`);
        return false;
    }
    confirm.click();

    // ④ 关掉「合成成功」提示，等面板恢复，好让下一轮继续
    await sleep(UI.craftResultWaitMs);
    click(UI.okBtnX, UI.okBtnY);
    await sleep(UI.afterCraftWaitMs);
    log.info(`${tag} 已完成合成 1 个浓缩树脂`);
    return true;
}

// 合成浓缩树脂
async function condensedResin() {
    let captureRegion = captureGameRegion();
    // 记录是否找到合成台
    let Alchemy = false;
    let retryCount = 0;
    const maxRetries = 2; // 最大重试次数

    while (!Alchemy && retryCount <= maxRetries) {
        // 对整个区域进行 OCR
        let resList = captureRegion.findMulti(RecognitionObject.ocrThis);
        captureRegion.dispose();
        for (let i = 0; i < resList.count; i++) {
            if (resList[i].text.includes("合成")) {

                // 找到合成台，点击合成台
                log.info("寻找合成台成功,开始与合成台交互");
                keyDown("VK_MENU");// Alt
                await sleep(1000);
                click(resList[i].x + 30, resList[i].y + 30); // 点击合成台选项
                await sleep(1000);
                click(resList[i].x + 30, resList[i].y + 30); // 跳过合成台对话
                await sleep(1500);
                keyUp("VK_MENU");// Alt
                await sleep(1000);

                const ro0 = captureGameRegion();
                let Resin0 = ro0.find(Clear);
                ro0.dispose();
                if (Resin0.isExist()) {
                    log.info("筛选中,先取消筛选");
                    await sleep(750);
                    Resin0.click();
                    await sleep(750);
                }

                // 图像识别浓缩树脂
                const ro1 = captureGameRegion();
                let Resin = ro1.find(CondensedResin);
                ro1.dispose();
                if (Resin.isExist()) {
                    Resin.click();
                    log.info("找到浓缩树脂,开始合成体力");
                    await sleep(750);

                    // 【自用新增】多个合成 = 反复执行「合成 1 个」原语
                    let done = 0;
                    for (let n = 1; n <= craftCount; n++) {
                        const ok = await craftOne(n, craftCount);
                        if (!ok) {
                            break; // 面板没了 / 找不到合成按钮 / 调试模式 → 不再继续
                        }
                        done++;
                    }
                    log.info(`[自用] 本次共完成 ${done} 次「合成 1 个」，目标 ${craftCount} 次`);
                    if (done < craftCount) {
                        log.warn(`[自用] 未达到目标次数（实际 ${done} / 目标 ${craftCount}），请检查日志中的告警`);
                    }
                } else {
                    log.warn("未能识别到浓缩树脂，不合成");
                }
                await sleep(1000);

                if (debugMode) {
                    log.warn("🚧 [调试模式] 保持合成界面不关闭，本次脚本到此结束");
                } else {
                    click(1845, 50); // 关闭页面
                    await sleep(2000);
                }
                Alchemy = true;
                break; // 找到合成台后跳出循环
            }
        }

        if (!Alchemy) {
            retryCount++;
            if (retryCount <= maxRetries) {
                log.warn(`未找到合成台，进行第 (${retryCount}/${maxRetries}) 次重试`);
                await sleep(1500);

                // 重新尝试路径执行
                try {
                    await AutoPath(location);
                    await sleep(1000);
                    captureRegion = captureGameRegion(); // 刷新捕获区域
                } catch (error) {
                    log.error(`路径重试失败: ${error.message}`);
                }
            }
        }
    }

    if (!Alchemy) {
        log.error(`连续${maxRetries}次未能找到合成台，中止任务`);
    }
    return Alchemy;
}

(async function () {
    // 检查配置是否存在
    if (!Object.keys(settings).includes("execute_Week")) {
        log.error("首次运行前请编辑JS脚本自定义配置");
        return;
    }

    // 检查是否应该运行
    const executeWeek = Array.from(settings.execute_Week || []);
    if (!shouldRunByWeekConfig(executeWeek)) {
        log.info(`交互或拾取："不运行"`);
        return;
    }

    // 【自用新增】合成数量 = 0 → 本次不合成：直接结束，连传送 / 合成台交互都不做
    if (craftCount === 0) {
        log.info("[自用] 合成数量=0 → 本次不合成，脚本直接结束");
        return;
    }

    // 【自用新增】开场打印参数，便于日志核对
    log.info(`[自用版] 合成数量=${craftCount}（= 执行「合成 1 个」原语 ${craftCount} 次），调试模式=${debugMode ? "开（不点合成）" : "关"}`);

    //main/======================================================================================
    setGameMetrics(1920, 1080, 1)
    await genshin.returnMainUi();
    try {
        if (!location) {
            location = "蒙德合成台";
            log.info(`未设置传送位置，默认前往 ${location}...`);
        }
        log.info(`正在前往 ${location} 合成浓缩树脂`);
        await AutoPath(location);
        await sleep(1000);
        log.info("寻找合成台");
        await condensedResin();
        if (debugMode) {
            // 【自用新增】调试模式保持合成面板打开，不做 returnMainUi
            log.warn("🚧 [调试模式] 脚本结束（合成界面未关闭）");
            return;
        }
        await sleep(1000);
        await genshin.returnMainUi();
        return;
    } catch (e) {
        log.error("传送失败，请检查设置");
        return;
    }
})();

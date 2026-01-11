import { BrowserWindow } from 'electron'
import { spawn, ChildProcessWithoutNullStreams } from 'child_process'
import { event } from '../../types/event'

let gstProc: ChildProcessWithoutNullStreams | null = null
let cached = Buffer.alloc(0)
let latestFrame: Buffer | null = null
let pushTimer: NodeJS.Timeout | null = null

// Y4M parsing state
let y4mHeaderParsed = false
let expectingFrameData = false

function frameSizeI420(w: number, h: number) {
    return w * h + (w * h) / 4 + (w * h) / 4
}

export function stopGstScreen() {
    if (pushTimer) {
        clearInterval(pushTimer)
        pushTimer = null
    }
    latestFrame = null
    cached = Buffer.alloc(0)
    y4mHeaderParsed = false
    expectingFrameData = false

    if (gstProc) {
        try { gstProc.kill('SIGKILL') } catch {}
        gstProc = null
    }
}

function consumeLine(): Buffer | null {
    const idx = cached.indexOf(0x0a) // '\n'
    if (idx < 0) return null
    const line = cached.subarray(0, idx + 1)
    cached = cached.subarray(idx + 1)
    return line
}

export function startGstScreen(
    mainWin: BrowserWindow,
    opts: { width: number; height: number; fps: number }
) {
    stopGstScreen()

    const { width, height, fps } = opts
    const frameSize = frameSizeI420(width, height)

    // ✅ 用 y4menc 输出：有 header + 每帧 "FRAME\n"
    const args = [
        '-q',
        'avfvideosrc', 'capture-screen=true',
        '!',
        'videorate', 'drop-only=true',
        '!',
        `video/x-raw,framerate=${fps}/1`,
        '!',
        'videoscale',
        '!',
        'videoconvert',
        '!',
        `video/x-raw,format=I420,width=${width},height=${height},framerate=${fps}/1`,
        '!',
        'queue', 'leaky=downstream', 'max-size-buffers=1',
        '!',
        'y4menc',
        '!',
        'fdsink', 'fd=1'
    ]

    gstProc = spawn('gst-launch-1.0', args, { stdio: ['ignore', 'pipe', 'pipe'] })

    gstProc.stderr.on('data', () => {
        // 调试需要时打开
        // console.log('[gst]', d.toString())
    })

    gstProc.stdout.on('data', (chunk: Buffer) => {
        cached = Buffer.concat([cached, chunk])

        // 1) 解析 Y4M header（第一行，以 "YUV4MPEG2" 开头）
        if (!y4mHeaderParsed) {
            const header = consumeLine()
            if (!header) return
            // 例：YUV4MPEG2 W1090 H1080 F60:1 Ip A0:0 C420jpeg XYSCSS=420JPEG\n
            if (!header.toString('ascii').startsWith('YUV4MPEG2')) {
                // 不是 y4m，直接放弃（理论上不会）
                return
            }
            y4mHeaderParsed = true
        }

        // 2) 每帧：先吃一行 "FRAME...\n" ，再吃固定大小的 I420 数据
        while (true) {
            if (!expectingFrameData) {
                const line = consumeLine()
                if (!line) return
                // 可能是 "FRAME\n" 或 "FRAME X...\n"
                if (!line.toString('ascii').startsWith('FRAME')) {
                    continue
                }
                expectingFrameData = true
            }

            if (expectingFrameData) {
                if (cached.length < frameSize) return
                const frame = cached.subarray(0, frameSize)
                cached = cached.subarray(frameSize)
                expectingFrameData = false

                // 只保留最新帧，防止积压延迟
                latestFrame = frame
            }
        }
    })

    gstProc.on('exit', () => {
        stopGstScreen()
    })

    // 按稳定节奏推帧到 renderer（60fps）
    const intervalMs = Math.max(1, Math.round(1000 / fps))
    pushTimer = setInterval(() => {
        if (!latestFrame) return
        const frame = latestFrame
        latestFrame = null
        mainWin.webContents.send(event.GST_SCREEN_FRAME, {
            width,
            height,
            format: 'I420',
            data: frame
        })
    }, intervalMs)
}

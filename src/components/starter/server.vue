<template>
    <div>
        <div style="display: flex;justify-content: center;">
            <div>
                <div style="margin-bottom:1em;">
                    <label for="connect-link">本机地址：</label>
                    <InputText type="text" id="connect-link" :disabled="!manualIP" v-model="connectLink"
                        style="width: 10em;" />
                    <Button icon="pi pi-sync" style="margin-left: 5px;" text rounded @click="getServerIP" />
                </div>
                <div>
                    <label for="connect-link">连接密码：</label>
                    <InputText type="text" id="connect-link" :disabled="status != StartStatus.STOP"
                        v-model="connectPassword" style="width: 10em;" />
                </div>
            </div>
        </div>
        <div class="buttons">
            <Button label="启动" v-show="status == StartStatus.STOP" @click="Start" />
            <Button label="停止" v-show="status == StartStatus.RUNNING" @click="Stop" severity="danger" />
        </div>
    </div>
</template>

<script setup lang="ts">
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { EventType } from '../../types/conn'
import { StartStatus, RTCdata, MouseData, ScreenData, MouseEventData, KeyBoardData } from '../../types/conn'
import { ServerConnect, CloseSocketIO, ServerVideoConnect } from '../../mainprocess/connection/connect'
import { ref, onMounted, watch } from 'vue'
// import { usePeerStore } from '../../store/index'
import { usePeerStore } from '../../store/app'
import { storeToRefs } from 'pinia'
import { useSettingStore } from '../../store/setting'

const props = defineProps(['status', 'SetStatus', 'toast'])
const connectLink = ref("")
const manualIP = ref(false)
const store = usePeerStore()
const settingStore = useSettingStore()
const { port, startup, connectPassword } = storeToRefs(settingStore)
let send: RTCRtpSender = undefined
let streams: MediaStream = undefined
let gstWriter: any = undefined
let gstTimer: any = undefined
let gstLatest: Uint8Array | null = null
let gstFrameIndex = 0
let gstSender: RTCRtpSender | undefined = undefined
let gstStream: MediaStream | undefined = undefined


async function getServerIP() {
    const ip = await window.oneMouse.GetLocalIP()
    if (ip == undefined) {
        manualIP.value = true
        props.toast.add({ severity: 'warn', summary: '系统提示', detail: '请手动设置本机IP！', life: 2000 })
    }
    connectLink.value = ip
}

onMounted(() => {
    getServerIP()
    window.oneMouse.ServerPortInuse(onServerPortinUse)
    if (startup.value) Start()
})
function isMacOS() {
  return navigator.userAgent.toLowerCase().includes('mac')
}

async function configureVideoSender(pc: RTCPeerConnection, sender: RTCRtpSender) {
  // 强约束：尽量锁 60fps + 不降分辨率 + 给足码率
  try {
    // 强制编码参数
    const p = sender.getParameters()
    p.encodings = p.encodings || [{}]
    p.encodings[0].maxBitrate = 50_000_000
    p.encodings[0].maxFramerate = 60
    p.encodings[0].scaleResolutionDownBy = 1
    p.degradationPreference = 'maintain-resolution'
    await sender.setParameters(p)
  } catch (e) {
    console.log('setParameters failed:', e)
  }

  // 优先协商 H264（mac 上更可能走硬编）
  try {
    const transceiver = pc.getTransceivers().find(t => t.sender === sender)
    if (!transceiver) return
    if (!RTCRtpSender.getCapabilities) return
    const caps = RTCRtpSender.getCapabilities('video')
    if (!caps) return
    const h264 = caps.codecs.filter(c => (c.mimeType || '').toLowerCase() === 'video/h264')
    if (h264.length > 0 && transceiver.setCodecPreferences) {
      transceiver.setCodecPreferences([...h264, ...caps.codecs])
    }
  } catch (e) {
    console.log('setCodecPreferences failed:', e)
  }
}

async function startGstCaptureAndSend(pc: RTCPeerConnection) {
  const width = 1920
  const height = 1080
  const fps = 60
  const frameDurationUs = Math.round(1_000_000 / fps)

  // TrackGenerator
  // @ts-ignore
  const generator = new MediaStreamTrackGenerator({ kind: 'video' })
  // @ts-ignore
  gstWriter = generator.writable.getWriter()
  // @ts-ignore
  const track: MediaStreamTrack = generator

  gstStream = new MediaStream([track])

  gstSender = pc.addTrack(track, gstStream)
  await configureVideoSender(pc, gstSender)

  // 主进程启动 gstreamer
  await (window as any).oneMouse.StartGstScreen({ width, height, fps })

  // 收帧：只保留最新帧
  ;(window as any).oneMouse.OnGstScreenFrame((pkt: any) => {
    gstLatest = new Uint8Array(pkt.data)
  })

  // 稳定 60fps 写入 generator：写不动就丢帧，保证“实时”不堆积
  gstFrameIndex = 0
  gstTimer = setInterval(async () => {
    if (!gstWriter) return
    if (!gstLatest) return

    const data = gstLatest
    gstLatest = null

    const ts = gstFrameIndex * frameDurationUs
    gstFrameIndex++

    try {
      // @ts-ignore
      const vf = new VideoFrame(data, {
        format: 'I420',
        codedWidth: width,
        codedHeight: height,
        timestamp: ts,
      })
      await gstWriter.write(vf)
      vf.close()
    } catch {
      // 丢帧即可，别堆积
    }
  }, Math.max(1, Math.round(1000 / fps)))
}

async function stopGstCapture(store: any) {
  try { (window as any).oneMouse.StopGstScreen() } catch {}

  if (gstTimer) {
    clearInterval(gstTimer)
    gstTimer = undefined
  }
  gstLatest = null

  try { await gstWriter?.close() } catch {}
  gstWriter = undefined

  try {
    if (gstSender && store?.ServerVideoPeer) {
      store.ServerVideoPeer.removeTrack(gstSender)
    }
  } catch {}

  gstSender = undefined
  gstStream = undefined
}

const isMac = navigator.userAgent.toLowerCase().includes('mac')
async function CatchDesktopVideo(data: ScreenData) {
  const open = data.open
  const sourceId = await window.oneMouse.GetDeskTopId()

  if (!store.ServerVideoPeer) {
    ServerVideoConnect(`http://${connectLink.value}`, port.value, connectPassword.value, onmessage)
  }

  // 关闭
  if (!open) {
    await stopGstCapture(store)

    if (send && store.ServerVideoPeer) {
      store.ServerVideoPeer.removeTrack(send)
    }
    if (streams) {
      streams.getTracks().forEach((track) => track.stop())
    }
    streams = undefined
    send = undefined
    return
  }

  const { frameRate, audio } = data
  if (frameRate) settingStore.updateFrameRate(frameRate)

  if (store.ServerVideoPeer && sourceId) {
    try {
      if (false) {
        console.log("mac capture")
        await startGstCaptureAndSend(store.ServerVideoPeer)
      } else {
        console.log("origin cap")
        // 非 mac：保留原 getDisplayMedia
        const stream = await navigator.mediaDevices.getDisplayMedia({
          audio: audio,
          video: { frameRate: Number.parseInt(settingStore.frameRate) }
        })
        streams = stream
        stream.getTracks().forEach(track => {
          send = store.ServerVideoPeer.addTrack(track, stream)
          // 告诉 WebRTC：这是屏幕内容（非常关键）
          track.contentHint = 'detail'


        })
        await configureVideoSender(store.ServerVideoPeer, send)
      }
    } catch (e) {
      console.log(e)
    }
  }
}


// 处理接受的datachannel消息
function onmessage(event: MessageEvent<any>) {
    const data: RTCdata = JSON.parse(event.data)
    switch (data.type) {
        case EventType.MOUSE: window.oneMouse.MouseAction(data.data as MouseData); break;
        case EventType.MOUSEEVENT: window.oneMouse.MouseEventAction(data.data as MouseEventData); break;
        case EventType.SCREEN: CatchDesktopVideo(data.data as ScreenData); break;
        case EventType.KEYBOARD: window.oneMouse.KeyBoardEventAction(data.data as KeyBoardData); break;
    }
}

async function ServerStart(port: number, password: number) {
    await window.oneMouse.StartServer(port, password)
    ServerConnect(`http://${connectLink.value}`, port, password, onmessage)
    ServerVideoConnect(`http://${connectLink.value}`, port, password, onmessage)
}

function Start() {
    ServerStart(port.value, connectPassword.value)
    props.SetStatus(StartStatus.RUNNING)
}

function Stop() {
    props.toast.removeAllGroups()
    window.oneMouse.StopServer()
    CloseSocketIO()
    store.ServerVideoPeer.close()
    store.ServerVideoPeer = undefined
    props.SetStatus(StartStatus.STOP)
}

function onServerPortinUse() {
    Stop()
    props.toast.add({ severity: 'warn', summary: '系统提示', detail: '当前端口被占用！', life: 2000 })
}

// 确保服务端始终拥有ServerVideoPeer
watch(() => store.ServerVideoPeer, (newpeer, oldpeer) => {
    if (newpeer === undefined) {
        console.log(`watch create new videoPeer`);
        ServerVideoConnect(`http://${connectLink.value}`, port.value, connectPassword.value, onmessage)
    }
})

</script>

<style scoped>
.buttons {
    display: flex;
    justify-content: center;
    margin-top: 1em;
}
</style>
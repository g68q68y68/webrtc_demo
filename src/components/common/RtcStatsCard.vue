<template>
  <div class="rtc-stats-card">
    <div class="title">RTC Stats</div>

    <div class="row">
      <span>Resolution</span>
      <span>{{ resolution }}</span>
    </div>

    <div class="row">
      <span>FPS</span>

      <span>{{ fps }}</span>
    </div>

    <div class="row">
      <span>Bitrate</span>
      <span>{{ bitrate }} kbps</span>
    </div>

    <div class="row">
      <span>Packet Loss</span>
      <span>{{ packetLoss }} %</span>
    </div>

    <div class="row">
      <span>Jitter</span>
      <span>{{ jitter }} ms</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from 'vue'
import {defineProps} from "vue";
const props = defineProps<{
  pc: RTCPeerConnection | null
}>()

const fps = ref(0)
const bitrate = ref(0)
const jitter = ref(0)
const packetLoss = ref(0)
const resolution = ref('—')

let timer: number | null = null

// 用于计算增量
let lastBytes = 0
let lastFrames = 0
let lastPackets = 0
let lastLost = 0
let lastTimestamp = 0

async function updateStats() {
  if (!props.pc) {
    console.log(props)
    console.log("什么也没有")
    return
  }

  try {
    console.log(props.pc)
    const stats = await props.pc.getStats()
    console.log("statsssssssss")

    let inbound: any = null
    stats.forEach(report => {
      if (report.type === 'inbound-rtp' && report.kind === 'video') {
        inbound = report
      }
    })

    if (!inbound) {
      // 如果没有 inbound 数据，重置显示
      fps.value = 0
      bitrate.value = 0
      jitter.value = 0
      packetLoss.value = 0
      resolution.value = '—'
      return
    }

    const now = inbound.timestamp

    // 初始化 lastTimestamp
    if (lastTimestamp === 0) {
      lastTimestamp = now
      lastBytes = inbound.bytesReceived || 0
      lastFrames = inbound.framesDecoded || 0
      lastPackets = inbound.packetsReceived || 0
      lastLost = inbound.packetsLost || 0
      return
    }

    const dt = (now - lastTimestamp) / 1000
    if (dt <= 0) return  // 避免除零错误

    // FPS 计算
    if (inbound.framesDecoded != null) {
      const frameDiff = inbound.framesDecoded - lastFrames
      fps.value = Math.round(frameDiff / dt)
      lastFrames = inbound.framesDecoded
    }

    // Bitrate 计算
    if (inbound.bytesReceived != null) {
      const bytesDiff = inbound.bytesReceived - lastBytes
      // kbps = (bytes * 8 bits/byte) / dt / 1024
      bitrate.value = Math.round((bytesDiff * 8) / dt / 1024)
      lastBytes = inbound.bytesReceived
    }

    // Packet loss 计算
    if (inbound.packetsReceived != null && inbound.packetsLost != null) {
      const packetDiff = inbound.packetsReceived - lastPackets
      const lostDiff = inbound.packetsLost - lastLost
      const total = packetDiff + lostDiff

      packetLoss.value = total > 0
          ? Number(((lostDiff / total) * 100).toFixed(1))
          : 0

      lastPackets = inbound.packetsReceived
      lastLost = inbound.packetsLost
    }

    // Jitter
    if (inbound.jitter != null) {
      jitter.value = Math.round(inbound.jitter * 1000)
    }

    // Resolution
    if (inbound.frameWidth && inbound.frameHeight) {
      resolution.value = `${inbound.frameWidth} × ${inbound.frameHeight}`
    }

    lastTimestamp = now

  } catch (error) {
    console.error('Failed to update RTC stats:', error)
  }
}

onMounted(() => {
  timer = window.setInterval(updateStats, 1000)
})

onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<style scoped>
.rtc-stats-card {
  position: fixed;
  top: 12px;
  right: 12px;
  z-index: 9999;

  background: rgba(0, 0, 0, 0.65);
  backdrop-filter: blur(6px);
  color: #fff;

  font-size: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  width: 180px;
  user-select: none;
}

.title {
  font-weight: 600;
  margin-bottom: 6px;
  text-align: center;
  opacity: 0.9;
}

.row {
  display: flex;
  justify-content: space-between;
  line-height: 1.6;
}
</style>

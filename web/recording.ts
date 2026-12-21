/** MediaRecorder's usual Opus container is not accepted by Chat Completions. */
export async function wavRecording(recording: File) {
  const rate = 24000
  const context = new OfflineAudioContext(1, 1, rate)
  const audio = await context.decodeAudioData(await recording.arrayBuffer())
  if (!audio.length || audio.duration > 65) throw Error("录音为空或过长，请重新录制")
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  const pcm = new DataView(new ArrayBuffer(44 + audio.length * 2))
  function tag(offset: number, value: string) {
    for (let i = 0; i < value.length; i++) pcm.setUint8(offset + i, value.charCodeAt(i))
  }
  tag(0, "RIFF")
  pcm.setUint32(4, pcm.byteLength - 8, true)
  tag(8, "WAVEfmt ")
  pcm.setUint32(16, 16, true)
  pcm.setUint16(20, 1, true) // PCM
  pcm.setUint16(22, 1, true) // mono
  pcm.setUint32(24, rate, true)
  pcm.setUint32(28, rate * 2, true)
  pcm.setUint16(32, 2, true)
  pcm.setUint16(34, 16, true)
  tag(36, "data")
  pcm.setUint32(40, audio.length * 2, true)
  for (let i = 0; i < audio.length; i++) {
    let value = 0
    for (const samples of channels) value += samples[i]!
    pcm.setInt16(
      44 + i * 2,
      Math.round(Math.max(-1, Math.min(1, value / channels.length)) * 32767),
      true,
    )
  }
  return new File([pcm.buffer], "语音.wav", { type: "audio/wav" })
}

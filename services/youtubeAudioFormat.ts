export type AudioQualityPreference = "standard" | "high" | "very_high";
export type YouTubeAudioFormat = { url?: unknown; mimeType?: unknown; bitrate?: unknown; [key: string]: unknown };
const TARGET: Record<AudioQualityPreference, number> = { standard: 0, high: 160_000, very_high: 256_000 };
export function selectBestYouTubeAudioFormat(formats: readonly YouTubeAudioFormat[], dataSaverEnabled: boolean, quality: AudioQualityPreference = "standard"): YouTubeAudioFormat | undefined {
 const audio=formats.filter(f=>typeof f.url==="string"&&f.url.length>0&&typeof f.mimeType==="string"&&f.mimeType.startsWith("audio/"));
 if(!audio.length)return undefined;
 const rate=(f:YouTubeAudioFormat)=>{const n=Number(f.bitrate||0);return Number.isFinite(n)&&n>0?n:0;};
 const legacy=(items:YouTubeAudioFormat[])=>[...items].sort((a,b)=>{const am=String(a.mimeType).includes("audio/mp4")?1:0,bm=String(b.mimeType).includes("audio/mp4")?1:0;return bm-am||rate(b)-rate(a);});
 if(dataSaverEnabled){const budget=audio.filter(f=>rate(f)>0&&rate(f)<=128_000);if(budget.length)return [...budget].sort((a,b)=>rate(b)-rate(a))[0];return legacy(audio)[0];}
 const target=TARGET[quality];if(target>0){const preferred=audio.filter(f=>rate(f)>=target);if(preferred.length)return [...preferred].sort((a,b)=>rate(b)-rate(a))[0];}
 return legacy(audio)[0];
}

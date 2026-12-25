// Limit decoders to local multimedia formats. No playlists or remote sources.
export const audioInputFlags = [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,ogg,wav,aac,flac,caf,avi,aiff,mpeg,mpegts,asf',
]

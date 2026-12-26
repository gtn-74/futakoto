import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'Futakoto - 二言語字幕で英語学習',
    short_name: 'Futakoto',
    version: '0.3.0',
    description: 'YouTubeとNetflixに英語と日本語の字幕を並べ、単語の意味調べ・1文ごとの停止・単語帳を追加します。',
    minimum_chrome_version: '111',
    permissions: ['storage'],
    host_permissions: [
      'https://api.dictionaryapi.dev/*',
      'https://*.nflxvideo.net/*',
      'https://www.netflix.com/*',
      'https://www.youtube.com/*',
      'https://*.googlevideo.com/*',
    ],
    action: { default_title: '単語帳を開く' },
  },
});

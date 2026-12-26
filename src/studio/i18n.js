/**
 * Studio UI localization — 8 languages (English, Spanish, Portuguese, French,
 * German, Japanese, Korean, Chinese). Pure dictionary + helpers; the React
 * binding lives in context/I18nContext.jsx and persists to localStorage and
 * the project's settings.language.
 */
export const LANGUAGES = [
  { code: 'en', label: 'English', short: 'EN' },
  { code: 'es', label: 'Español', short: 'ES' },
  { code: 'pt', label: 'Português', short: 'PT' },
  { code: 'fr', label: 'Français', short: 'FR' },
  { code: 'de', label: 'Deutsch', short: 'DE' },
  { code: 'ja', label: '日本語', short: 'JA' },
  { code: 'ko', label: '한국어', short: 'KO' },
  { code: 'zh', label: '中文', short: 'ZH' },
];
export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code);
export const DEFAULT_LANGUAGE = 'en';

const D = {
  en: {
    studio: 'Studio', save: 'Save', saving: 'Saving', saved: 'Saved', unsaved: 'Unsaved', saveFailed: 'Save failed',
    undo: 'Undo', redo: 'Redo', beatMaker: 'Beat Maker', import: 'Import', record: 'Record', mixdown: 'Mixdown',
    publish: 'Publish', play: 'Play', pause: 'Pause', stop: 'Stop', bpm: 'BPM', instruments: 'Instruments',
    effects: 'Effects', autoPitch: 'AutoPitch', vocalTune: 'Vocal Tune', flayrTune: 'Flayr Tune', midiEditor: 'MIDI Editor', track: 'Track',
    mixer: 'Mixer', export: 'Export', analyzer: 'Analyzer', live: 'Live', loops: 'Loops', soundfonts: 'SoundFonts',
    settings: 'Audio Settings', metronome: 'Metronome', tempo: 'Tempo & Meter', automation: 'Automation',
    home: 'Home', discover: 'Discover', library: 'Library', feed: 'Feed', profile: 'Profile', search: 'Search',
    login: 'Log in', signUp: 'Sign up', create: 'Create', newProject: 'New project', startProject: 'Start a project',
    studioStartTitle: 'Make music, right in your browser', openStudio: 'Open Studio', allProjects: 'All projects',
    stems: 'Stems ZIP', projectFile: 'Project file', importProject: 'Import project', exportMix: 'Export mix',
    cancel: 'Cancel', close: 'Close', delete: 'Delete', duplicate: 'Duplicate', split: 'Split', rename: 'Rename',
    songtree: 'Songtree', loopsBrowser: 'Loop Browser', liveMode: 'Live Performance', apply: 'Apply', reset: 'Reset',
    normal: 'Normalize audio', autoSplit: 'Auto Split', timeStretch: 'Time Stretch', pitchShift: 'Pitch Shift',
  },
  es: {
    studio: 'Estudio', save: 'Guardar', saving: 'Guardando', saved: 'Guardado', unsaved: 'Sin guardar', saveFailed: 'Error al guardar',
    undo: 'Deshacer', redo: 'Rehacer', beatMaker: 'Creador de ritmos', import: 'Importar', record: 'Grabar', mixdown: 'Mezcla',
    publish: 'Publicar', play: 'Reproducir', pause: 'Pausa', stop: 'Detener', bpm: 'BPM', instruments: 'Instrumentos',
    effects: 'Efectos', autoPitch: 'AutoPitch', vocalTune: 'Afinar voz', flayrTune: 'Flayr Tune', midiEditor: 'Editor MIDI', track: 'Pista',
    mixer: 'Mezclador', export: 'Exportar', analyzer: 'Analizador', live: 'En vivo', loops: 'Bucles', soundfonts: 'SoundFonts',
    settings: 'Ajustes de audio', metronome: 'Metrónomo', tempo: 'Tempo y compás', automation: 'Automatización',
    home: 'Inicio', discover: 'Descubrir', library: 'Biblioteca', feed: 'Comunidad', profile: 'Perfil', search: 'Buscar',
    login: 'Iniciar sesión', signUp: 'Registrarse', create: 'Crear', newProject: 'Nuevo proyecto', startProject: 'Empieza un proyecto',
    studioStartTitle: 'Crea música directamente en tu navegador', openStudio: 'Abrir Studio', allProjects: 'Todos los proyectos',
    stems: 'Stems ZIP', projectFile: 'Archivo de proyecto', importProject: 'Importar proyecto', exportMix: 'Exportar mezcla',
    cancel: 'Cancelar', close: 'Cerrar', delete: 'Eliminar', duplicate: 'Duplicar', split: 'Dividir', rename: 'Renombrar',
    songtree: 'Songtree', loopsBrowser: 'Explorador de bucles', liveMode: 'Actuación en vivo', apply: 'Aplicar', reset: 'Restablecer',
    normal: 'Normalizar audio', autoSplit: 'División automática', timeStretch: 'Estirar tiempo', pitchShift: 'Cambiar tono',
  },
  pt: {
    studio: 'Estúdio', save: 'Salvar', saving: 'Salvando', saved: 'Salvo', unsaved: 'Não salvo', saveFailed: 'Falha ao salvar',
    undo: 'Desfazer', redo: 'Refazer', beatMaker: 'Criador de batidas', import: 'Importar', record: 'Gravar', mixdown: 'Mixagem',
    publish: 'Publicar', play: 'Reproduzir', pause: 'Pausar', stop: 'Parar', bpm: 'BPM', instruments: 'Instrumentos',
    effects: 'Efeitos', autoPitch: 'AutoPitch', vocalTune: 'Afinação vocal', flayrTune: 'Flayr Tune', midiEditor: 'Editor MIDI', track: 'Faixa',
    mixer: 'Mixer', export: 'Exportar', analyzer: 'Analisador', live: 'Ao vivo', loops: 'Loops', soundfonts: 'SoundFonts',
    settings: 'Configurações de áudio', metronome: 'Metrônomo', tempo: 'Andamento e compasso', automation: 'Automação',
    home: 'Início', discover: 'Descobrir', library: 'Biblioteca', feed: 'Comunidade', profile: 'Perfil', search: 'Buscar',
    login: 'Entrar', signUp: 'Cadastrar', create: 'Criar', newProject: 'Novo projeto', startProject: 'Comece um projeto',
    studioStartTitle: 'Faça música direto no navegador', openStudio: 'Abrir Studio', allProjects: 'Todos os projetos',
    stems: 'Stems ZIP', projectFile: 'Arquivo do projeto', importProject: 'Importar projeto', exportMix: 'Exportar mixagem',
    cancel: 'Cancelar', close: 'Fechar', delete: 'Excluir', duplicate: 'Duplicar', split: 'Dividir', rename: 'Renomear',
    songtree: 'Songtree', loopsBrowser: 'Navegador de loops', liveMode: 'Apresentação ao vivo', apply: 'Aplicar', reset: 'Redefinir',
    normal: 'Normalizar áudio', autoSplit: 'Divisão automática', timeStretch: 'Esticar tempo', pitchShift: 'Mudar tom',
  },
  fr: {
    studio: 'Studio', save: 'Enregistrer', saving: 'Enregistrement', saved: 'Enregistré', unsaved: 'Non enregistré', saveFailed: 'Échec de l’enregistrement',
    undo: 'Annuler', redo: 'Rétablir', beatMaker: 'Créateur de rythmes', import: 'Importer', record: 'Enregistrer', mixdown: 'Mixage',
    publish: 'Publier', play: 'Lecture', pause: 'Pause', stop: 'Arrêter', bpm: 'BPM', instruments: 'Instruments',
    effects: 'Effets', autoPitch: 'AutoPitch', vocalTune: 'Accord vocal', flayrTune: 'Flayr Tune', midiEditor: 'Éditeur MIDI', track: 'Piste',
    mixer: 'Mixeur', export: 'Exporter', analyzer: 'Analyseur', live: 'Live', loops: 'Boucles', soundfonts: 'SoundFonts',
    settings: 'Réglages audio', metronome: 'Métronome', tempo: 'Tempo et mesure', automation: 'Automatisation',
    home: 'Accueil', discover: 'Découvrir', library: 'Bibliothèque', feed: 'Communauté', profile: 'Profil', search: 'Rechercher',
    login: 'Connexion', signUp: 'S’inscrire', create: 'Créer', newProject: 'Nouveau projet', startProject: 'Lancer un projet',
    studioStartTitle: 'Faites de la musique dans votre navigateur', openStudio: 'Ouvrir Studio', allProjects: 'Tous les projets',
    stems: 'Stems ZIP', projectFile: 'Fichier projet', importProject: 'Importer un projet', exportMix: 'Exporter le mix',
    cancel: 'Annuler', close: 'Fermer', delete: 'Supprimer', duplicate: 'Dupliquer', split: 'Scinder', rename: 'Renommer',
    songtree: 'Songtree', loopsBrowser: 'Navigateur de boucles', liveMode: 'Performance live', apply: 'Appliquer', reset: 'Réinitialiser',
    normal: 'Normaliser l’audio', autoSplit: 'Découpe auto', timeStretch: 'Étirement temporel', pitchShift: 'Transposition',
  },
  de: {
    studio: 'Studio', save: 'Speichern', saving: 'Speichert', saved: 'Gespeichert', unsaved: 'Ungespeichert', saveFailed: 'Speichern fehlgeschlagen',
    undo: 'Rückgängig', redo: 'Wiederholen', beatMaker: 'Beat-Studio', import: 'Importieren', record: 'Aufnehmen', mixdown: 'Mixdown',
    publish: 'Veröffentlichen', play: 'Wiedergabe', pause: 'Pause', stop: 'Stopp', bpm: 'BPM', instruments: 'Instrumente',
    effects: 'Effekte', autoPitch: 'AutoPitch', vocalTune: 'Gesangsstimmung', flayrTune: 'Flayr Tune', midiEditor: 'MIDI-Editor', track: 'Spur',
    mixer: 'Mixer', export: 'Exportieren', analyzer: 'Analysator', live: 'Live', loops: 'Loops', soundfonts: 'SoundFonts',
    settings: 'Audioeinstellungen', metronome: 'Metronom', tempo: 'Tempo & Takt', automation: 'Automatisierung',
    home: 'Start', discover: 'Entdecken', library: 'Bibliothek', feed: 'Community', profile: 'Profil', search: 'Suchen',
    login: 'Anmelden', signUp: 'Registrieren', create: 'Erstellen', newProject: 'Neues Projekt', startProject: 'Projekt starten',
    studioStartTitle: 'Musik machen – direkt im Browser', openStudio: 'Studio öffnen', allProjects: 'Alle Projekte',
    stems: 'Stems-ZIP', projectFile: 'Projektdatei', importProject: 'Projekt importieren', exportMix: 'Mix exportieren',
    cancel: 'Abbrechen', close: 'Schließen', delete: 'Löschen', duplicate: 'Duplizieren', split: 'Teilen', rename: 'Umbenennen',
    songtree: 'Songtree', loopsBrowser: 'Loop-Browser', liveMode: 'Live-Auftritt', apply: 'Anwenden', reset: 'Zurücksetzen',
    normal: 'Audio normalisieren', autoSplit: 'Auto-Split', timeStretch: 'Time Stretch', pitchShift: 'Tonhöhe',
  },
  ja: {
    studio: 'スタジオ', save: '保存', saving: '保存中', saved: '保存済み', unsaved: '未保存', saveFailed: '保存失敗',
    undo: '元に戻す', redo: 'やり直す', beatMaker: 'ビートメーカー', import: 'インポート', record: '録音', mixdown: 'ミックスダウン',
    publish: '公開', play: '再生', pause: '一時停止', stop: '停止', bpm: 'BPM', instruments: '楽器',
    effects: 'エフェクト', autoPitch: 'AutoPitch', vocalTune: 'ボーカルチューン', flayrTune: 'Flayr Tune', midiEditor: 'MIDIエディター', track: 'トラック',
    mixer: 'ミキサー', export: 'エクスポート', analyzer: 'アナライザー', live: 'ライブ', loops: 'ループ', soundfonts: 'SoundFonts',
    settings: 'オーディオ設定', metronome: 'メトロノーム', tempo: 'テンポと拍子', automation: 'オートメーション',
    home: 'ホーム', discover: '見つける', library: 'ライブラリ', feed: 'フィード', profile: 'プロフィール', search: '検索',
    login: 'ログイン', signUp: '新規登録', create: '作成', newProject: '新規プロジェクト', startProject: 'プロジェクトを始める',
    studioStartTitle: 'ブラウザでそのまま音楽制作', openStudio: 'スタジオを開く', allProjects: 'すべてのプロジェクト',
    stems: 'ステム ZIP', projectFile: 'プロジェクトファイル', importProject: 'プロジェクトをインポート', exportMix: 'ミックスを書き出す',
    cancel: 'キャンセル', close: '閉じる', delete: '削除', duplicate: '複製', split: '分割', rename: '名前を変更',
    songtree: 'Songtree', loopsBrowser: 'ループブラウザー', liveMode: 'ライブパフォーマンス', apply: '適用', reset: 'リセット',
    normal: 'オーディオを正規化', autoSplit: '自動分割', timeStretch: 'タイムストレッチ', pitchShift: 'ピッチシフト',
  },
  ko: {
    studio: '스튜디오', save: '저장', saving: '저장 중', saved: '저장됨', unsaved: '저장 안 됨', saveFailed: '저장 실패',
    undo: '실행 취소', redo: '다시 실행', beatMaker: '비트 메이커', import: '가져오기', record: '녹음', mixdown: '믹스다운',
    publish: '게시', play: '재생', pause: '일시정지', stop: '정지', bpm: 'BPM', instruments: '악기',
    effects: '이펙트', autoPitch: 'AutoPitch', vocalTune: '보컬 튠', flayrTune: 'Flayr Tune', midiEditor: 'MIDI 편집기', track: '트랙',
    mixer: '믹서', export: '내보내기', analyzer: '분석기', live: '라이브', loops: '루프', soundfonts: 'SoundFonts',
    settings: '오디오 설정', metronome: '메트로놈', tempo: '템포 및 박자', automation: '오토메이션',
    home: '홈', discover: '둘러보기', library: '라이브러리', feed: '피드', profile: '프로필', search: '검색',
    login: '로그인', signUp: '회원가입', create: '만들기', newProject: '새 프로젝트', startProject: '프로젝트 시작하기',
    studioStartTitle: '브라우저에서 바로 음악 만들기', openStudio: '스튜디오 열기', allProjects: '모든 프로젝트',
    stems: '스템 ZIP', projectFile: '프로젝트 파일', importProject: '프로젝트 가져오기', exportMix: '믹스 내보내기',
    cancel: '취소', close: '닫기', delete: '삭제', duplicate: '복제', split: '분할', rename: '이름 변경',
    songtree: 'Songtree', loopsBrowser: '루프 브라우저', liveMode: '라이브 공연', apply: '적용', reset: '초기화',
    normal: '오디오 노멀라이즈', autoSplit: '자동 분할', timeStretch: '타임 스트레치', pitchShift: '피치 시프트',
  },
  zh: {
    studio: '工作室', save: '保存', saving: '保存中', saved: '已保存', unsaved: '未保存', saveFailed: '保存失败',
    undo: '撤销', redo: '重做', beatMaker: '节拍制作器', import: '导入', record: '录音', mixdown: '混音导出',
    publish: '发布', play: '播放', pause: '暂停', stop: '停止', bpm: 'BPM', instruments: '乐器',
    effects: '效果器', autoPitch: 'AutoPitch', vocalTune: '人声调音', flayrTune: 'Flayr Tune', midiEditor: 'MIDI 编辑器', track: '轨道',
    mixer: '混音台', export: '导出', analyzer: '分析器', live: '现场', loops: '循环素材', soundfonts: 'SoundFonts',
    settings: '音频设置', metronome: '节拍器', tempo: '速度与拍号', automation: '自动化',
    home: '首页', discover: '发现', library: '音乐库', feed: '动态', profile: '个人主页', search: '搜索',
    login: '登录', signUp: '注册', create: '创建', newProject: '新建项目', startProject: '开始项目',
    studioStartTitle: '在浏览器里直接做音乐', openStudio: '打开工作室', allProjects: '所有项目',
    stems: '分轨 ZIP', projectFile: '项目文件', importProject: '导入项目', exportMix: '导出混音',
    cancel: '取消', close: '关闭', delete: '删除', duplicate: '复制', split: '分割', rename: '重命名',
    songtree: 'Songtree', loopsBrowser: '循环素材库', liveMode: '现场演出', apply: '应用', reset: '重置',
    normal: '音频标准化', autoSplit: '自动分割', timeStretch: '时间拉伸', pitchShift: '音高变换',
  },
};

export const TRANSLATIONS = D;
export const TRANSLATION_KEYS = Object.keys(D.en);
export const TRANSLATION_LANGUAGE_COUNT = Object.keys(D).length;

export function normalizeLanguage(value, fallback = DEFAULT_LANGUAGE) {
  const code = String(value || '').toLowerCase().slice(0, 2);
  return D[code] ? code : fallback;
}

/** Translate a key; falls back to English then the key itself. */
export function t(lang, key, vars = null) {
  const code = normalizeLanguage(lang);
  let s = D[code]?.[key] ?? D.en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

export function languageLabel(code) {
  return LANGUAGES.find((l) => l.code === code)?.label || 'English';
}

const STORAGE_KEY = 'bl_language';
export function loadStoredLanguage() {
  try {
    if (typeof localStorage !== 'undefined') return normalizeLanguage(localStorage.getItem(STORAGE_KEY));
  } catch { /* noop */ }
  return DEFAULT_LANGUAGE;
}

export function storeLanguage(code) {
  const clean = normalizeLanguage(code);
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, clean); } catch { /* noop */ }
  return clean;
}

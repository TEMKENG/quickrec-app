# Quellindex (generiert)

- [10-init.js](app/10-init.js): 312 Zeilen; isSettingsWindow, transcriptAiTemplate, transcriptAiMain, transcriptAiMeeting, FORMATS, extOf, toast, setStatus, fmtTime, fmtSize, transcriptAiContexts, transcriptAiRequests, aiContext, syncAiPanel, refreshAiStatus, aiThreads, threadsOf, setAiTranscript, renameAiThread, scrollAiThread, appendAiMessage, runTranscriptAi, chooseAiModel, showAiPhase, installAiGpu
- [20-models.js](app/20-models.js): 212 Zeilen; syncMode, SHAPES, SHAPE_ORDER, setShape, updateBubble, SETTINGS, saveSettings, loadSettings, updateModelScope, meetingModelStatus, COHERE_LIVE, cohereLiveReady, isBatchModel, modelsForScope, renderModelDetails, refreshModels
- [30-controls.js](app/30-controls.js): 218 Zeilen; updateMeetingEngine, updateMeetingModelControls, openSettingsWindow, updateSelectedModel, saveAsrSettings, installNemo, installNemoModel, installWhisperModel, listDevices, showAppVersion
- [40-recording.js](app/40-recording.js): 363 Zeilen; getCam, getMic, start, elapsed, sendBar, togglePause, stop, cancel, cleanup, finish, refreshDir, refreshWhisper, trUi, decodePcm16k, importSources, canRetranscribe, transcribeFile, canImport, IMPORT_VIDEO, isPlayableVideo, setImportReading, copyVideo, importFile
- [50-library.js](app/50-library.js): 185 Zeilen; quitApp, showResult, libraryObserver, renderLib, paintLibrary, confirmTrash, askConfirm
- [55-edit.js](app/55-edit.js): 58 Zeilen; transcriptDrafts, showEditor, writeDraft, saveDrafts, reopenResult
- [57-sync.js](app/57-sync.js): 109 Zeilen; syncTranscript, markRows, wordRanges, markWord, followPlayback, syncPlayhead
- [58-captions.js](app/58-captions.js): 78 Zeilen; CAPTION_LINE, captionChunks, captionStamp, captionEscape, captionText, updateCaptions, showCaptions, setCaptions
- [60-meeting.js](app/60-meeting.js): 273 Zeilen; setMeetingStatus, meetingErrorMessage, releaseMeetingCapture, floatSamplesToPcm, meetingStamp, meetingClock, meetingFilenameStem, meetingSpeakerColor, meetingSpeaker, joinMeetingText, orderedMeetingSegments, refreshMeetingActions, renderMeetingTranscript, appendMeetingWords, meetingNemoMessage
- [65-meeting-video.js](app/65-meeting-video.js): 128 Zeilen; RECORD_LABEL, RECORD_HINT, showRecordHint, showMeetingPreview, composeScreenCam, prepareMeetingVideo, pauseMeetingVideo, videoOffset, finishMeetingVideo, abortMeetingVideo
- [70-meeting-io.js](app/70-meeting-io.js): 478 Zeilen; connectNemoOnce, connectNemo, chunkEngineName, transcribeMeetingChunk, commitMeetingNemo, stopMeeting, runMeetingStop, storeMeeting
- [72-meeting-final.js](app/72-meeting-final.js): 118 Zeilen; closeMeetingAudioPause, meetingWallOffset, parseSrtCues, joinPcm, refineMeetingTranscript, transcribeOverlapped, replaceMeetingTail, showMeetingLiveWords, restoreMeetingPeriod
- [80-selftest.js](app/80-selftest.js): 399 Zeilen; selftestPlayback, selftest
- [90-docs.js](app/90-docs.js): 106 Zeilen; docsScreens, selftestExtra

# QuickRec

QuickRec is a Windows desktop app for recording screen, camera, microphone and system audio. It transcribes recordings and other audio or video files, and answers questions about them with a local language model. Your recordings, transcripts and questions stay on your PC; at startup the app asks GitHub whether a newer version exists, which you can turn off.

![QuickRec main window](docs/screenshots/main-window.png)

| Library | Meeting |
|---|---|
| ![Library](docs/screenshots/library.png) | ![Meeting](docs/screenshots/meeting.png) |

- Record the screen, the camera or both, with a movable camera bubble
- Transcribe offline with Whisper, Parakeet, TinyASR or Cohere Transcribe, and compare models on the same file
- Summaries, key points, tasks and questions with a local model, on an NVIDIA GPU or the CPU
- Meetings with live transcription (experimental)

The app interface is German.

## Documentation

- [User guide](docs/USER_GUIDE.md)
- [Developer guide](docs/DEVELOPER_GUIDE.md)
- [Changelog](CHANGELOG.md)
- [Documentation website](https://temkeng.github.io/quickrec-app/)

## Build

`npm ci`, then `npm run build:installer` creates the Windows setup in `installer/`. Requirements and checks are in the [developer guide](docs/DEVELOPER_GUIDE.md#6-build-and-test).

## License

QuickRec is licensed under the [MIT License](LICENSE). Runtimes and models have [their own licenses](docs/DEVELOPER_GUIDE.md#third-party-components-and-models).

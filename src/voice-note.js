export function releaseMicrophone(stream) {
  for (const track of stream.getTracks()) track.stop();
}

export function recordVoice(stream) {
  try {
    const recorder = new MediaRecorder(stream);
    const pieces = [];
    const result = new Promise((resolve, reject) => {
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data.size) pieces.push(event.data);
      });
      recorder.addEventListener('stop', () => {
        releaseMicrophone(stream);
        resolve(new Blob(pieces, { type: recorder.mimeType }));
      }, { once: true });
      recorder.addEventListener('error', (event) => {
        releaseMicrophone(stream);
        reject(event.error ?? new Error('Ses kaydı yarıda kaldı.'));
      }, { once: true });
    });
    recorder.start();
    return {
      result,
      stop() {
        if (recorder.state !== 'inactive') recorder.stop();
      },
    };
  } catch (error) {
    releaseMicrophone(stream);
    throw error;
  }
}

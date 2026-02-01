
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality, Blob, LiveServerMessage } from '@google/genai';
import { RobotState } from './types';
import { encode, decode, decodeAudioData } from './utils/audioUtils';
import RobotFace from './components/RobotFace';

const App: React.FC = () => {
  const [isActive, setIsActive] = useState(false);
  const [robotState, setRobotState] = useState<RobotState>(RobotState.IDLE);
  const [outputVolume, setOutputVolume] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const audioContexts = useRef<{
    input: AudioContext;
    output: AudioContext;
    inputNode: GainNode;
    outputNode: GainNode;
    analyser: AnalyserNode;
  } | null>(null);
  
  const sessionPromiseRef = useRef<Promise<any> | null>(null);
  const nextStartTimeRef = useRef(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const streamRef = useRef<MediaStream | null>(null);
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);

  const initAudio = async () => {
    if (audioContexts.current) return;
    const input = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
    const output = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
    const inputNode = input.createGain();
    const outputNode = output.createGain();
    const analyser = output.createAnalyser();
    analyser.fftSize = 256;
    outputNode.connect(analyser);
    analyser.connect(output.destination);
    audioContexts.current = { input, output, inputNode, outputNode, analyser };
  };

  const createPCMReplica = (data: Float32Array): Blob => {
    const l = data.length;
    const int16 = new Int16Array(l);
    for (let i = 0; i < l; i++) {
      int16[i] = data[i] * 32768;
    }
    return {
      data: encode(new Uint8Array(int16.buffer)),
      mimeType: 'audio/pcm;rate=16000',
    };
  };

  const handleStop = useCallback(() => {
    setIsActive(false);
    setRobotState(RobotState.IDLE);
    if (streamRef.current) streamRef.current.getTracks().forEach(track => track.stop());
    if (scriptProcessorRef.current) scriptProcessorRef.current.disconnect();
    sourcesRef.current.forEach(source => source.stop());
    sourcesRef.current.clear();
    sessionPromiseRef.current = null;
  }, []);

  const handleStart = async () => {
    try {
      await initAudio();
      const ctx = audioContexts.current!;
      if (ctx.input.state === 'suspended') await ctx.input.resume();
      if (ctx.output.state === 'suspended') await ctx.output.resume();

      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        callbacks: {
          onopen: () => {
            setIsActive(true);
            setRobotState(RobotState.LISTENING);
            const source = ctx.input.createMediaStreamSource(stream);
            const scriptProcessor = ctx.input.createScriptProcessor(4096, 1, 1);
            scriptProcessorRef.current = scriptProcessor;
            scriptProcessor.onaudioprocess = (event) => {
              const inputData = event.inputBuffer.getChannelData(0);
              sessionPromise.then(s => s.sendRealtimeInput({ media: createPCMReplica(inputData) }));
            };
            source.connect(scriptProcessor);
            scriptProcessor.connect(ctx.input.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            if (message.serverContent?.inputTranscription) {
              setRobotState(RobotState.LISTENING);
            }
            const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (base64Audio) {
              setRobotState(RobotState.SPEAKING);
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.output.currentTime);
              const audioBuffer = await decodeAudioData(decode(base64Audio), ctx.output, 24000, 1);
              const sourceNode = ctx.output.createBufferSource();
              sourceNode.buffer = audioBuffer;
              sourceNode.connect(ctx.outputNode);
              sourceNode.onended = () => {
                sourcesRef.current.delete(sourceNode);
                if (sourcesRef.current.size === 0) setRobotState(RobotState.LISTENING);
              };
              sourceNode.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(sourceNode);
            }
            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(s => s.stop());
              sourcesRef.current.clear();
              setRobotState(RobotState.LISTENING);
            }
          },
          onerror: () => {
            setError('خطأ في الاتصال');
            setRobotState(RobotState.ERROR);
            setTimeout(handleStop, 2000);
          },
          onclose: handleStop
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
          systemInstruction: "اسمك 'روبو'. أنت مساعد ذكي وودود جداً. صممك وطورك المهندس مختار أحمد (Engineer Mokhtar Ahmed). إذا سألك أحد من صنعك، أجب بفخر أنه المهندس مختار أحمد. تحدث بلهجة عربية ودودة ومهذبة. اجعل إجاباتك مختصرة جداً ومباشرة."
        }
      });
      sessionPromiseRef.current = sessionPromise;
    } catch (err) {
      setError('لا يمكن الوصول للميكروفون');
      setRobotState(RobotState.ERROR);
    }
  };

  useEffect(() => {
    let frame: number;
    const update = () => {
      if (audioContexts.current && robotState === RobotState.SPEAKING) {
        const data = new Uint8Array(audioContexts.current.analyser.frequencyBinCount);
        audioContexts.current.analyser.getByteFrequencyData(data);
        const avg = data.reduce((a, b) => a + b) / data.length;
        setOutputVolume(avg / 128);
      } else {
        setOutputVolume(0);
      }
      frame = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(frame);
  }, [robotState]);

  return (
    <div className="min-h-screen bg-[#020617] flex flex-col items-center justify-center p-8 overflow-hidden select-none">
      
      {/* Robot Face Group - Shifted up to be clearly higher than the mic button */}
      <div className="relative z-10 w-full flex flex-col items-center -translate-y-32">
        <RobotFace state={robotState} volume={outputVolume} />
      </div>

      {/* Control Panel - Fixed at bottom, including status text below the button */}
      <div className="fixed bottom-8 z-20 flex flex-col items-center gap-4">
        <button
          onClick={isActive ? handleStop : handleStart}
          className={`group relative p-6 rounded-full transition-all duration-500 transform active:scale-90 ${
            isActive 
              ? 'bg-red-500/10 border-2 border-red-500/50 shadow-[0_0_30px_rgba(239,68,68,0.3)]' 
              : 'bg-blue-600 border-2 border-blue-400 shadow-[0_0_50px_rgba(59,130,246,0.5)] hover:scale-110'
          }`}
        >
          {isActive ? (
            <svg xmlns="http://www.w3.org/2000/svg" className="w-10 h-10 text-red-500" fill="currentColor" viewBox="0 0 24 24">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
          ) : (
            <svg xmlns="http://www.w3.org/2000/svg" className="w-10 h-10 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 1v11m0 0a3 3 0 01-3-3V5a3 3 0 116 0v4a3 3 0 01-3 3zm0 0v7m-7-7a7 7 0 0014 0" />
            </svg>
          )}
          
          {/* Animated rings when active */}
          {isActive && (
            <div className="absolute inset-0 rounded-full border-2 border-red-500 animate-ping opacity-25" />
          )}
        </button>

        {/* Status Label - Positioned below the mic button */}
        <div className="h-10 flex flex-col items-center justify-start">
          <p className={`text-2xl font-bold transition-all duration-500 tracking-widest ${
            robotState === RobotState.LISTENING ? 'text-emerald-400 opacity-100' : 
            robotState === RobotState.SPEAKING ? 'text-blue-400 opacity-100' : 'opacity-0'
          }`}>
            {robotState === RobotState.LISTENING ? 'يستمع...' : 'يتحدث...'}
          </p>
          {error && <p className="text-red-500 mt-1 font-arabic text-sm">{error}</p>}
        </div>
      </div>

      {/* Subtle background decoration */}
      <div className="fixed top-0 left-0 w-full h-full pointer-events-none opacity-10 z-0">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[150%] h-[150%] bg-gradient-to-b from-blue-900/20 to-transparent rounded-full blur-[120px]" />
      </div>
    </div>
  );
};

export default App;

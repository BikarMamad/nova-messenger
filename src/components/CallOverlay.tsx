import { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import { Avatar } from './Avatar.tsx';
import { apiFetch, formatDuration } from '../lib/api.ts';
import type { ActiveCallState, Language } from '../types.ts';
import { getDict } from '../i18n.ts';

interface CallOverlayProps {
  call: ActiveCallState;
  language: Language;
  onSendSignal: (payload: Record<string, unknown>) => void;
  incomingOffer: RTCSessionDescriptionInit | null;
  incomingAnswer: RTCSessionDescriptionInit | null;
  incomingIce: RTCIceCandidateInit | null;
  onClose: () => void;
}

export function CallOverlay({
  call,
  language,
  onSendSignal,
  incomingOffer,
  incomingAnswer,
  incomingIce,
  onClose,
}: CallOverlayProps) {
  const t = getDict(language);
  const [status, setStatus] = useState<'ringing' | 'connecting' | 'active'>(call.status);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(call.type === 'audio');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const iceQueueRef = useRef<RTCIceCandidateInit[]>([]);

  useEffect(() => {
    if (status !== 'active') return;
    const timer = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(timer);
  }, [status]);

  function cleanupMedia() {
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
  }

  useEffect(() => {
    return () => cleanupMedia();
  }, []);

  async function initPeerConnection(): Promise<RTCPeerConnection> {
    if (pcRef.current) return pcRef.current;

    let iceServers: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
    try {
      const cfg = await apiFetch<{ iceServers: RTCIceServer[] }>('/api/webrtc/config');
      if (cfg.iceServers?.length) iceServers = cfg.iceServers;
    } catch {
      // Fallback to default public STUN
    }

    const pc = new RTCPeerConnection({ iceServers });
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        onSendSignal({
          type: 'webrtc:ice-candidate',
          callId: call.callId,
          targetUserId: call.peer.id,
          candidate: ev.candidate.toJSON(),
        });
      }
    };
    pc.ontrack = (ev) => {
      if (remoteVideoRef.current && ev.streams[0]) {
        remoteVideoRef.current.srcObject = ev.streams[0];
        void remoteVideoRef.current.play().catch(() => {});
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setStatus('active');
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        setError('Connection interrupted.');
      }
    };

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Calling requires HTTPS and camera/microphone support on this browser.');
    }
    const constraints: MediaStreamConstraints = {
      audio: true,
      video: call.type === 'video' ? { facingMode: 'user' } : false,
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    localStreamRef.current = stream;
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = stream;
      void localVideoRef.current.play().catch(() => {});
    }
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    pcRef.current = pc;
    return pc;
  }

  // Outgoing call creates offer once peer accepts (or immediately for signaling)
  useEffect(() => {
    if (call.direction === 'outgoing' && call.status === 'connecting') {
      setStatus('connecting');
      (async () => {
        try {
          const pc = await initPeerConnection();
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          onSendSignal({
            type: 'webrtc:offer',
            callId: call.callId,
            targetUserId: call.peer.id,
            sdp: offer,
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Camera or microphone permission denied.');
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.status, call.direction]);

  // Handle incoming offer (callee side)
  useEffect(() => {
    if (!incomingOffer || call.direction !== 'incoming' || status === 'ringing') return;
    (async () => {
      try {
        const pc = await initPeerConnection();
        await pc.setRemoteDescription(new RTCSessionDescription(incomingOffer));
        for (const cand of iceQueueRef.current) {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        iceQueueRef.current = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        onSendSignal({
          type: 'webrtc:answer',
          callId: call.callId,
          targetUserId: call.peer.id,
          sdp: answer,
        });
        setStatus('active');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to establish call media.');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingOffer, status]);

  // Handle incoming answer (caller side)
  useEffect(() => {
    if (!incomingAnswer || !pcRef.current) return;
    (async () => {
      try {
        await pcRef.current!.setRemoteDescription(new RTCSessionDescription(incomingAnswer));
        for (const cand of iceQueueRef.current) {
          await pcRef.current!.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
        iceQueueRef.current = [];
        setStatus('active');
      } catch {
        setError('Could not complete WebRTC handshake.');
      }
    })();
  }, [incomingAnswer]);

  // Handle ICE candidates
  useEffect(() => {
    if (!incomingIce) return;
    if (pcRef.current && pcRef.current.remoteDescription) {
      void pcRef.current.addIceCandidate(new RTCIceCandidate(incomingIce)).catch(() => {});
    } else {
      iceQueueRef.current.push(incomingIce);
    }
  }, [incomingIce]);

  async function handleAccept() {
    setError('');
    setStatus('connecting');
    try {
      await initPeerConnection();
      onSendSignal({
        type: 'call:accept',
        callId: call.callId,
        targetUserId: call.peer.id,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Please allow camera/microphone permissions.');
    }
  }

  function handleDecline() {
    cleanupMedia();
    onSendSignal({
      type: 'call:reject',
      callId: call.callId,
      targetUserId: call.peer.id,
    });
    onClose();
  }

  function handleEnd() {
    cleanupMedia();
    onSendSignal({
      type: 'call:end',
      callId: call.callId,
      targetUserId: call.peer.id,
    });
    onClose();
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((tr) => {
      tr.enabled = !next;
    });
  }

  function toggleCamera() {
    const next = !cameraOff;
    setCameraOff(next);
    localStreamRef.current?.getVideoTracks().forEach((tr) => {
      tr.enabled = !next;
    });
  }

  return (
    <div className="fixed inset-0 z-50 h-dvh bg-slate-950/95 text-white flex flex-col items-center justify-between p-5 pt-safe pb-safe sm:p-10">
      {/* Top call info */}
      <div className="text-center space-y-1 z-10 pt-2">
        <p className="text-xs text-slate-400">
          {call.type === 'video' ? t.videoCall : t.voiceCall}
          <span aria-hidden="true"> · </span>
          {status === 'active' ? (
            <span className="font-mono-num text-emerald-400">{formatDuration(elapsed)}</span>
          ) : status === 'connecting' ? (
            'Connecting...'
          ) : call.direction === 'incoming' ? (
            t.incomingCall
          ) : (
            t.calling
          )}
        </p>
        <h2 className="text-2xl font-semibold tracking-tight">{call.peer.displayName}</h2>
        <p className="text-sm text-slate-400">@{call.peer.username}</p>
        {error && <p className="text-xs text-rose-400 pt-2 max-w-xs mx-auto">{error}</p>}
      </div>

      {/* Media viewport */}
      <div className="relative flex-1 w-full max-w-4xl my-4 sm:my-6 flex items-center justify-center rounded-2xl overflow-hidden bg-slate-900/70 border border-slate-800">
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className={`w-full h-full object-cover ${call.type === 'video' && status === 'active' ? 'block' : 'hidden'}`}
        />

        {(call.type === 'audio' || status !== 'active') && (
          <div className="flex flex-col items-center gap-4">
            <Avatar src={call.peer.avatarUrl} name={call.peer.displayName} size="xl" />
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Volume2 className="w-4 h-4" />
              <span>{status === 'active' ? 'WebRTC Connected' : call.direction === 'incoming' ? t.incomingCall : t.calling}</span>
            </div>
          </div>
        )}

        {call.type === 'video' && (
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            className="absolute bottom-3 end-3 w-24 sm:w-44 aspect-[3/4] sm:aspect-video rounded-xl object-cover bg-slate-800 border border-slate-700 shadow-lg"
          />
        )}
      </div>

      {/* Controls */}
      <div className="flex items-center justify-center gap-4 z-10 pb-2">
        {call.direction === 'incoming' && status === 'ringing' ? (
          <>
            <button
              type="button"
              onClick={handleDecline}
              className="w-14 h-14 rounded-full bg-rose-600 hover:bg-rose-700 flex items-center justify-center transition-colors"
              aria-label={t.decline}
            >
              <PhoneOff className="w-6 h-6" />
            </button>
            <button
              type="button"
              onClick={handleAccept}
              className="w-14 h-14 rounded-full bg-emerald-600 hover:bg-emerald-700 flex items-center justify-center transition-colors"
              aria-label={t.accept}
            >
              <Phone className="w-6 h-6" />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={toggleMute}
              className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors ${
                muted ? 'bg-slate-200 text-slate-900' : 'bg-slate-800 hover:bg-slate-700 text-white'
              }`}
              aria-label="Toggle microphone"
            >
              {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>
            {call.type === 'video' && (
              <button
                type="button"
                onClick={toggleCamera}
                className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors ${
                  cameraOff ? 'bg-slate-200 text-slate-900' : 'bg-slate-800 hover:bg-slate-700 text-white'
                }`}
                aria-label="Toggle camera"
              >
                {cameraOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
              </button>
            )}
            <button
              type="button"
              onClick={handleEnd}
              className="w-14 h-14 rounded-full bg-rose-600 hover:bg-rose-700 flex items-center justify-center transition-colors"
              aria-label={t.endCall}
            >
              <PhoneOff className="w-6 h-6" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity, AlertTriangle, AudioLines, BatteryCharging, CheckCircle2,
  ChevronRight, Clock3, Compass, Crosshair, Gauge, LogOut, MapPin,
  Menu, Mic, MicOff, Navigation, Plus, RadioTower, RefreshCw, Route, Send,
  ShieldCheck, Signal, Siren, Wifi, WifiOff, X
} from 'lucide-react'
import {
  Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis
} from 'recharts'
import { MapContainer, Marker, Polyline, TileLayer, useMap } from 'react-leaflet'
import L from 'leaflet'
import { isSupabaseConfigured, supabase } from './lib/supabase'
import { hasFreshGpsFix, TELEMETRY_MAX_AGE_MS } from './lib/gps'

const DEFAULT_CENTER = [-13.9626, 33.7741]
const fmt = (n, digits = 5) => Number.isFinite(Number(n)) ? Number(n).toFixed(digits) : '—'
const timeLabel = (v) => new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

const userIcon = L.divIcon({
  className: 'user-marker-wrap',
  html: '<div class="user-marker"><span></span></div>',
  iconSize: [24, 24],
  iconAnchor: [12, 12]
})
const destinationIcon = L.divIcon({
  className: 'destination-marker-wrap',
  html: '<div class="destination-marker"><span></span></div>',
  iconSize: [24, 24],
  iconAnchor: [12, 12]
})

function MapUpdater({ center }) {
  const map = useMap()
  useEffect(() => {
    if (center && Number.isFinite(center[0]) && Number.isFinite(center[1])) {
      map.setView(center, Math.max(map.getZoom(), 16), { animate: true })
    }
  }, [center, map])
  return null
}

function Login({ onLogin }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (!supabase) {
      setError('Supabase is not configured for this dashboard.')
      return
    }
    setBusy(true); setError('')
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    setBusy(false)
    if (error) setError(error.message)
    else if (data.session) onLogin(data.session)
    else setError('Unable to sign in. Please try again.')
  }
  return <div className="login-screen">
    <div className="login-card">
      <div className="brand-mark"><Navigation size={24}/></div>
      <div className="eyebrow">SMART MOBILITY PLATFORM</div>
      <h1>Welcome back</h1>
      <p className="muted">Sign in to access your navigation monitoring center.</p>
      <form onSubmit={submit} className="login-form">
        <label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required placeholder="you@example.com"/></label>
        <label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required placeholder="Your password"/></label>
        {error && <div className="error-text">{error}</div>}
        <button className="primary-btn full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in securely'} <ChevronRight size={17}/></button>
      </form>
      <div className="login-foot"><ShieldCheck size={15}/> Protected dashboard access</div>
    </div>
  </div>
}

function StatCard({ icon: Icon, label, value, detail, tone = 'blue', status }) {
  return <div className="stat-card">
    <div className="stat-top"><span className={`stat-icon ${tone}`}><Icon size={18}/></span>{status && <span className={`pill ${status.kind}`}>{status.text}</span>}</div>
    <div className="stat-label">{label}</div>
    <div className="stat-value">{value}</div>
    <div className="stat-detail">{detail}</div>
  </div>
}

function VoiceInputButton({ listening, onClick }) {
  return <button
    type="button"
    className={`voice-btn ${listening ? 'listening' : ''}`}
    onClick={onClick}
    aria-label={listening ? 'Stop voice input' : 'Enter destination by voice'}
    aria-pressed={listening}
    title={listening ? 'Stop listening' : 'Enter destination by voice'}
  >
    {listening ? <MicOff size={16}/> : <Mic size={16}/>}
  </button>
}

export default function App() {
  const [session, setSession] = useState(null)
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured)
  const [telemetry, setTelemetry] = useState(null)
  const [history, setHistory] = useState([])
  const [events, setEvents] = useState([])
  const [devices, setDevices] = useState([])
  const [devicesLoading, setDevicesLoading] = useState(false)
  const [deviceBusy, setDeviceBusy] = useState(false)
  const [deviceError, setDeviceError] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const [deviceId, setDeviceId] = useState('')
  const [lastSeen, setLastSeen] = useState(null)
  const [activeTab, setActiveTab] = useState('overview')
  const [destination, setDestination] = useState('')
  const [routeData, setRouteData] = useState(null)
  const [routeBusy, setRouteBusy] = useState(false)
  const [routeError, setRouteError] = useState('')
  const [voiceListening, setVoiceListening] = useState(false)
  const [voiceError, setVoiceError] = useState('')
  const speechRecognition = useRef(null)
  const [guidanceDeviceId, setGuidanceDeviceId] = useState('ESP32-NAV-001')
  const [guidanceRoute, setGuidanceRoute] = useState(null)
  const [guidanceBusy, setGuidanceBusy] = useState(false)
  const [guidanceError, setGuidanceError] = useState('')
  const [mobileMenu, setMobileMenu] = useState(false)
  const [toast, setToast] = useState('')

  useEffect(() => () => {
    speechRecognition.current?.abort()
  }, [])

  function startVoiceInput() {
    if (voiceListening) {
      speechRecognition.current?.stop()
      return
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRecognition) {
      setVoiceError('Voice input is not supported in this browser. Type the destination instead.')
      return
    }

    setVoiceError('')
    const recognition = new SpeechRecognition()
    recognition.lang = navigator.language || 'en-US'
    recognition.continuous = false
    recognition.interimResults = false
    recognition.onresult = event => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim()
      if (transcript) {
        setDestination(transcript)
        setRouteData(null)
        setRouteError('')
      } else {
        setVoiceError('No destination was recognized. Try speaking again or type it.')
      }
    }
    recognition.onerror = event => {
      const messages = {
        'not-allowed': 'Microphone access was denied. Allow microphone access or type the destination.',
        'service-not-allowed': 'Speech recognition is unavailable. Type the destination instead.',
        'no-speech': 'No speech was detected. Try again or type the destination.',
        'audio-capture': 'No microphone was found. Connect a microphone or type the destination.',
        network: 'Speech recognition needs an internet connection. Type the destination instead.'
      }
      setVoiceError(messages[event.error] || 'Voice input failed. Try again or type the destination.')
    }
    recognition.onend = () => {
      if (speechRecognition.current === recognition) {
        speechRecognition.current = null
        setVoiceListening(false)
      }
    }

    speechRecognition.current = recognition
    try {
      recognition.start()
      setVoiceListening(true)
    } catch (error) {
      speechRecognition.current = null
      setVoiceError(`Could not start voice input: ${error.message}`)
    }
  }

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) {
        console.error('Failed to fetch session:', error)
      } else {
        setSession(data.session)
      }
      setAuthLoading(false)
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next); setAuthLoading(false)
    })
    return () => listener.subscription.unsubscribe()
  }, [])

  const loadInitial = useCallback(async () => {
    if (!supabase || !session) return
    const [latest, hist, ev] = await Promise.all([
      supabase.from('navigation_telemetry').select('*').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('navigation_telemetry').select('created_at,distance_cm,obstacle_detected').order('created_at', { ascending: false }).limit(40),
      supabase.from('navigation_events').select('*').order('created_at', { ascending: false }).limit(30)
    ])

    if (latest.error) console.error('Failed to load latest telemetry:', latest.error)
    if (hist.error) console.error('Failed to load telemetry history:', hist.error)
    if (ev.error) console.error('Failed to load events:', ev.error)

    if (latest.data) { setTelemetry(latest.data); setLastSeen(latest.data.created_at) }
    else setTelemetry(null)
    if (hist.data) setHistory([...hist.data].reverse())
    else setHistory([])
    if (ev.data) setEvents(ev.data)
    else setEvents([])
  }, [session])

  useEffect(() => { loadInitial() }, [loadInitial])

  const loadDevices = useCallback(async () => {
    if (!supabase || !session) return
    setDevicesLoading(true)
    const { data, error } = await supabase
      .from('navigation_devices')
      .select('device_id,name,created_at')
      .order('created_at', { ascending: false })
    setDevicesLoading(false)
    if (error) {
      setDeviceError(`Could not load devices: ${error.message}`)
      return
    }
    setDeviceError('')
    setDevices(data || [])
  }, [session])

  useEffect(() => { loadDevices() }, [loadDevices])

  useEffect(() => {
    if (!supabase || !session) return
    const channel = supabase.channel('navigation-live')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'navigation_telemetry' }, payload => {
        const row = payload.new
        setTelemetry(row); setLastSeen(row.created_at)
        setHistory(prev => [...prev, row].slice(-40))
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'navigation_events' }, payload => {
        setEvents(prev => [payload.new, ...prev].slice(0, 30))
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  }, [session])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3500)
    return () => clearTimeout(t)
  }, [toast])

  const online = Boolean(lastSeen && Date.now() - new Date(lastSeen).getTime() < TELEMETRY_MAX_AGE_MS)
  const hasFix = hasFreshGpsFix(telemetry)
  const audioReady = Boolean(telemetry?.speech_ready ?? telemetry?.player_ready)
  const center = hasFix ? [Number(telemetry.latitude), Number(telemetry.longitude)] : DEFAULT_CENTER
  const chartData = useMemo(() => history.map((r, i) => ({
    time: timeLabel(r.created_at), distance: Number(r.distance_cm) || 0, index: i
  })), [history])

  useEffect(() => {
    if (!devices.length) return
    if (devices.some(device => device.device_id === 'ESP32-NAV-001')) {
      if (!devices.some(device => device.device_id === guidanceDeviceId)) {
        setGuidanceDeviceId('ESP32-NAV-001')
      }
    } else if (!devices.some(device => device.device_id === guidanceDeviceId)) {
      setGuidanceDeviceId(devices[0].device_id)
    }
  }, [devices, guidanceDeviceId])

  useEffect(() => {
    if (!supabase || !guidanceRoute?.id) return
    let active = true
    const channel = supabase.channel(`guidance-route-${guidanceRoute.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'navigation_guidance_routes',
        filter: `id=eq.${guidanceRoute.id}`
      }, payload => setGuidanceRoute(payload.new))
      .subscribe()
    const refreshRouteStatus = () => {
      supabase.from('navigation_guidance_routes')
        .select('*')
        .eq('id', guidanceRoute.id)
        .maybeSingle()
        .then(({ data, error }) => {
          if (!active) return
          if (error) {
            setGuidanceError(`Could not read device route status: ${error.message}`)
            return
          }
          if (data) setGuidanceRoute(data)
        })
    }
    refreshRouteStatus()
    const routeStatusTimer = setInterval(refreshRouteStatus, 3000)
    return () => {
      active = false
      clearInterval(routeStatusTimer)
      supabase.removeChannel(channel)
    }
  }, [guidanceRoute?.id])

  async function sendGuidanceToDevice(route = routeData, targetDeviceId = guidanceDeviceId) {
    if (!supabase || !session) {
      setGuidanceError('Sign in before sending guidance to the ESP32.')
      return
    }
    if (!route?.steps?.length) return

    setGuidanceBusy(true)
    setGuidanceError('')
    try {
      const { data, error } = await supabase
        .rpc('enqueue_navigation_guidance', {
          p_device_id: targetDeviceId,
          p_destination: route.place,
          p_steps: route.steps
        })
        .single()
      if (error) {
        setGuidanceError(`Could not send route guidance: ${error.message}`)
        return
      }
      setGuidanceRoute(data)
    } catch (error) {
      setGuidanceError(`Could not send route guidance: ${error.message || 'Network request failed.'}`)
    } finally {
      setGuidanceBusy(false)
    }
  }

  async function signOut() {
    if (!supabase) {
      setSession(null)
      return
    }
    const { error } = await supabase.auth.signOut()
    if (error) {
      setToast(error.message || 'Unable to sign out right now.')
      return
    }
    setSession(null)
  }

  async function addDevice(e) {
    e.preventDefault()
    if (!supabase) {
      setDeviceError('Supabase is not configured for this dashboard.')
      return
    }
    const cleanDeviceId = deviceId.trim()
    const cleanDeviceName = deviceName.trim()
    if (!cleanDeviceId || !cleanDeviceName) {
      setDeviceError('Enter both a device name and device ID.')
      return
    }
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(cleanDeviceId)) {
      setDeviceError('Device ID may contain only letters, numbers, dots, underscores and hyphens (1–64 characters).')
      return
    }

    setDeviceBusy(true)
    setDeviceError('')
    const { data, error } = await supabase
      .from('navigation_devices')
      .insert({ device_id: cleanDeviceId, name: cleanDeviceName })
      .select('device_id,name,created_at')
      .single()
    setDeviceBusy(false)
    if (error) {
      setDeviceError(error.code === '23505'
        ? 'That device ID is already registered.'
        : `Could not add device: ${error.message}`)
      return
    }
    setDevices(current => [data, ...current])
    setDeviceId('')
    setDeviceName('')
    setToast('Device added to your Supabase registry.')
  }

  async function buildRoute(e) {
    e.preventDefault()
    if (!destination.trim()) return
    setRouteBusy(true); setRouteError(''); setRouteData(null); setGuidanceRoute(null); setGuidanceError('')
    try {
      const q = encodeURIComponent(destination.trim())
      const geoRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${q}`)
      if (!geoRes.ok) throw new Error('Could not search for that destination.')
      const places = await geoRes.json()
      if (!places.length) throw new Error('Destination not found. Try a nearby landmark or town.')
      const dest = [Number(places[0].lat), Number(places[0].lon)]

      let targetDeviceId = guidanceDeviceId
      let { data: deviceFix, error: fixError } = await supabase
        .from('navigation_telemetry')
        .select('device_id,latitude,longitude,gps_valid,gps_age_ms,created_at')
        .eq('device_id', targetDeviceId)
        .eq('gps_valid', true)
        .not('latitude', 'is', null)
        .not('longitude', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (fixError) throw new Error(`Could not read the selected device GPS fix: ${fixError.message}`)

      if (!hasFreshGpsFix(deviceFix)) {
        const { data: recentFixes, error: recentFixError } = await supabase
          .from('navigation_telemetry')
          .select('device_id,latitude,longitude,gps_valid,gps_age_ms,created_at')
          .eq('gps_valid', true)
          .not('latitude', 'is', null)
          .not('longitude', 'is', null)
          .order('created_at', { ascending: false })
          .limit(50)
        if (recentFixError) throw new Error(`Could not search for a device GPS fix: ${recentFixError.message}`)

        const alternateFix = recentFixes?.find(hasFreshGpsFix)
        if (alternateFix?.device_id) {
          targetDeviceId = alternateFix.device_id
          deviceFix = alternateFix
          setGuidanceDeviceId(targetDeviceId)
        } else {
          throw new Error(`No recent GPS position is available for ${targetDeviceId}. Move outdoors, wait for the GPS satellite fix, then try again.`)
        }
      }

      const origin = [Number(deviceFix.latitude), Number(deviceFix.longitude)]
      const { data: walkingRoute, error: walkingRouteError } = await supabase.functions.invoke('walking-route', {
        body: { origin, destination: dest }
      })
      if (walkingRouteError) {
        let message = walkingRouteError.message
        if (walkingRouteError.context instanceof Response) {
          const details = await walkingRouteError.context.json().catch(() => null)
          if (typeof details?.error === 'string') message = details.error
        }
        throw new Error(`Could not calculate a walking route: ${message}`)
      }
      if (!walkingRoute?.steps?.length) throw new Error('No walking route was returned for this destination.')
      const allSteps = walkingRoute.steps
      if (allSteps.length > 32) throw new Error('This route has too many turns for live ESP32 guidance. Try a closer destination.')
      const steps = allSteps.map((step, index) => ({
        instruction: step.instruction,
        distance: step.distance,
        distanceToManeuver: index === 0 ? 0 : allSteps[index - 1].distance,
        location: step.location
      }))
      const newRoute = { destination: dest, origin, coords: walkingRoute.coordinates, distance: walkingRoute.distance, duration: walkingRoute.duration, steps, place: places[0].display_name, deviceId: targetDeviceId, hasLiveOrigin: true }
      setRouteData(newRoute)
      setActiveTab('tracking')
      await sendGuidanceToDevice(newRoute, newRoute.deviceId)
    } catch (err) { setRouteError(err.message || 'Route could not be created.') }
    finally { setRouteBusy(false) }
  }

  if (!isSupabaseConfigured) return <div className="setup-screen">
    <div className="setup-card">
      <div className="brand-mark"><Navigation size={24}/></div>
      <div className="eyebrow">INITIAL SETUP REQUIRED</div>
      <h1>Connect your cloud project</h1>
      <p className="muted">Add your Supabase project URL and publishable/anon key to the local <code>.env</code> file. Then restart the Vite server.</p>
      <pre>VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co{'\n'}VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY</pre>
      <p className="muted small">See README.md for database setup, authentication and deployment instructions.</p>
    </div>
  </div>
  if (authLoading) return <div className="loading-screen"><div className="loader"/><span>Loading secure workspace…</span></div>
  if (!session) return <Login onLogin={setSession}/>

  const navItems = [
    ['overview', 'Overview', Activity],
    ['tracking', 'Live tracking', MapPin],
    ['obstacles', 'Obstacle monitoring', AlertTriangle],
    ['events', 'Event history', Clock3],
    ['devices', 'Devices', RadioTower]
  ]

  return <div className="app-shell">
    <aside className={`sidebar ${mobileMenu ? 'mobile-open' : ''}`}>
      <div className="sidebar-brand"><div className="brand-mark"><Navigation size={20}/></div><div><b>SMART<span>NAV</span></b><small>CONTROL CENTER</small></div><button className="mobile-close" onClick={()=>setMobileMenu(false)}><X/></button></div>
      <div className="side-caption">WORKSPACE</div>
      <nav>{navItems.map(([id, label, Icon]) => <button key={id} className={`nav-item ${activeTab===id?'active':''}`} onClick={()=>{setActiveTab(id);setMobileMenu(false)}}><Icon size={18}/>{label}{activeTab===id && <span className="nav-active-dot"/>}</button>)}</nav>
      <div className="sidebar-bottom">
        <div className="device-mini"><div className="device-mini-top"><span className={`online-dot ${online?'':'offline'}`}/><b>Navigation unit</b></div><small>{online?'Connected to cloud':'Waiting for device'}</small><div className="device-id">ESP32 · UNIT 01</div></div>
        <button className="nav-item signout" onClick={signOut}><LogOut size={17}/> Sign out</button>
        <div className="sidebar-version">SMART NAVIGATION · V1.0</div>
      </div>
    </aside>

    <main className="main-area">
      <header className="topbar">
        <div className="topbar-left"><button className="mobile-menu" onClick={()=>setMobileMenu(true)}><Menu/></button><div><div className="breadcrumb">WORKSPACE <ChevronRight size={12}/> <b>{navItems.find(n=>n[0]===activeTab)?.[1].toUpperCase()}</b></div><h2>{navItems.find(n=>n[0]===activeTab)?.[1]}</h2></div></div>
        <div className="topbar-right"><div className={`connection-chip ${online?'connected':'disconnected'}`}><span className="online-dot"/> {online?'DEVICE ONLINE':'DEVICE OFFLINE'}</div><div className="avatar">{session.user.email?.[0]?.toUpperCase() || 'U'}</div></div>
      </header>

      <div className="content">
        {activeTab==='overview' && <>
          <div className="welcome-row"><div><div className="eyebrow">SYSTEM OVERVIEW</div><h1>Navigation at a glance<span>.</span></h1><p className="muted">Monitor your pedestrian navigation hardware in real time.</p></div><div className="updated-label"><RefreshCw size={14}/> {lastSeen ? `Updated ${timeLabel(lastSeen)}` : 'Awaiting first telemetry'}</div></div>
          <div className="stats-grid">
            <StatCard icon={Wifi} label="DEVICE CONNECTION" value={online?'Online':'Offline'} detail={lastSeen?`Last seen ${timeLabel(lastSeen)}`:'No data received yet'} tone={online?'green':'red'} status={{text:online?'CONNECTED':'NO SIGNAL',kind:online?'good':'bad'}}/>
            <StatCard icon={Crosshair} label="GPS POSITION" value={hasFix?'GPS fixed':'Searching'} detail={hasFix?`${fmt(telemetry.latitude)}, ${fmt(telemetry.longitude)}`:'Waiting for satellite fix'} tone="blue" status={{text:hasFix?'VALID FIX':'NO FIX',kind:hasFix?'good':'warn'}}/>
            <StatCard icon={AlertTriangle} label="OBSTACLE DISTANCE" value={telemetry?.distance_cm!=null?`${fmt(telemetry.distance_cm,1)} cm`:'—'} detail="Ultrasonic HC-SR04" tone={telemetry?.obstacle_detected?'red':'green'} status={{text:telemetry?.obstacle_detected?'OBSTACLE':'CLEAR',kind:telemetry?.obstacle_detected?'bad':'good'}}/>
            <StatCard icon={RadioTower} label="GPS SATELLITES" value={telemetry?.satellites ?? '—'} detail="NEO-6M satellite count" tone="purple"/>
          </div>
          <div className="overview-grid">
            <section className="panel map-panel"><div className="panel-heading"><div><h3>Live GPS location</h3><p>Current position reported by the navigation unit</p></div><span className={`pill ${hasFix?'good':'warn'}`}>{hasFix?'GPS LOCKED':'NO GPS FIX'}</span></div><div className="map-frame"><MapContainer center={center} zoom={hasFix?16:13} scrollWheelZoom><TileLayer attribution='&copy; OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"/>{hasFix&&<Marker position={center} icon={userIcon}/>}<MapUpdater center={center}/></MapContainer>{!hasFix&&<div className="map-overlay"><MapPin size={20}/> Waiting for a valid GPS position</div>}</div><div className="coordinate-row"><div><small>LATITUDE</small><b>{hasFix?fmt(telemetry.latitude,6):'—'}</b></div><div><small>LONGITUDE</small><b>{hasFix?fmt(telemetry.longitude,6):'—'}</b></div><div><small>GPS AGE</small><b>{telemetry?.gps_age_ms!=null?`${(telemetry.gps_age_ms/1000).toFixed(1)} s`:'—'}</b></div></div></section>
            <section className="panel"><div className="panel-heading"><div><h3>Obstacle distance</h3><p>Ultrasonic sensor · 50 cm alert threshold</p></div><span className="live-tag"><span/> LIVE</span></div><div className="chart-wrap">{chartData.length?<ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData}><defs><linearGradient id="distanceFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#38bdf8" stopOpacity={0.28}/><stop offset="100%" stopColor="#38bdf8" stopOpacity={0}/></linearGradient></defs><CartesianGrid stroke="#263247" strokeDasharray="3 3" vertical={false}/><XAxis dataKey="time" tick={{fill:'#8290a6',fontSize:10}} tickLine={false} axisLine={false} minTickGap={25}/><YAxis tick={{fill:'#8290a6',fontSize:10}} tickLine={false} axisLine={false} width={35}/><Tooltip contentStyle={{background:'#111b2b',border:'1px solid #2b3a50',borderRadius:10,color:'#e5edf8'}}/><Area type="monotone" dataKey="distance" stroke="#38bdf8" strokeWidth={2} fill="url(#distanceFill)" name="Distance (cm)"/></AreaChart></ResponsiveContainer>:<div className="empty-chart"><Activity size={24}/><span>Distance history will appear when telemetry arrives.</span></div>}</div><div className="threshold-note"><span className="threshold-line"/> Alert threshold: <b>50 cm</b></div></section>
          </div>
          <div className="bottom-grid">
            <section className="panel system-panel"><div className="panel-heading"><div><h3>Hardware status</h3><p>Subsystem availability from latest device report</p></div><ShieldCheck size={19} className="muted-icon"/></div><div className="system-list"><SystemRow icon={MapPin} name="NEO-6M GPS" detail={hasFix?'Valid location fix':'Waiting for GPS fix'} good={hasFix}/><SystemRow icon={Siren} name="HC-SR04 ultrasonic" detail={telemetry?.distance_cm!=null?'Sensor data received':'Awaiting sensor data'} good={telemetry?.distance_cm!=null}/><SystemRow icon={AudioLines} name="ESP32 speech output" detail={audioReady?'LM386 audio output ready':'Not confirmed'} good={audioReady}/><SystemRow icon={Wifi} name="Wi-Fi connection" detail={online?'Telemetry reaching cloud':'No recent cloud telemetry'} good={online}/></div></section>
            <section className="panel quick-route"><div className="panel-heading"><div><h3>Plan a destination</h3><p>Find a destination and send live audio guidance</p></div><Route size={19} className="muted-icon"/></div><form className="route-form" onSubmit={buildRoute}><div className="input-with-icon"><MapPin size={17}/><input value={destination} onChange={e=>setDestination(e.target.value)} placeholder="Enter destination or landmark"/><VoiceInputButton listening={voiceListening} onClick={startVoiceInput}/></div><button className="primary-btn" disabled={routeBusy}>{routeBusy?'Finding route…':'Find route'} <ChevronRight size={16}/></button></form>{voiceListening&&<p className="voice-hint" role="status" aria-live="polite">Listening… say a destination.</p>}{voiceError&&<p className="error-text" role="alert">{voiceError}</p>}{routeError&&<p className="error-text">{routeError}</p>}<div className="route-foot">Speak or type a destination, review it, then send route guidance to the ESP32.</div></section>
          </div>
        </>}

        {activeTab === 'tracking' && <div className="page-stack">
          <div className="page-intro"><div><div className="eyebrow">POSITION & ROUTING</div><h1>Live tracking</h1><p className="muted">View the device location and plan a destination route.</p></div></div>
          <section className="panel tracking-map-panel">
            <div className="panel-heading"><div><h3>Navigation map</h3><p>{hasFix ? 'Live device position' : 'Map centered on the default Blantyre area until GPS locks'}</p></div><span className={`pill ${online ? 'good' : 'warn'}`}>{online ? 'DEVICE ONLINE' : 'DEVICE OFFLINE'}</span></div>
            <div className="tracking-map">
              <MapContainer center={routeData?.origin || center} zoom={hasFix ? 16 : 13} scrollWheelZoom>
                <TileLayer attribution='&copy; OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"/>
                {routeData?.hasLiveOrigin && <Marker position={routeData.origin} icon={userIcon}/>}
                {!routeData && hasFix && <Marker position={center} icon={userIcon}/>}
                {routeData && <><Marker position={routeData.destination} icon={destinationIcon}/><Polyline positions={routeData.coords} pathOptions={{ color: '#38bdf8', weight: 5, opacity: .85 }}/></>}
                <MapUpdater center={routeData?.origin || center}/>
              </MapContainer>
            </div>
            <div className="tracking-coords"><div><small>DEVICE LATITUDE</small><b>{hasFix ? fmt(telemetry.latitude, 6) : '—'}</b></div><div><small>DEVICE LONGITUDE</small><b>{hasFix ? fmt(telemetry.longitude, 6) : '—'}</b></div><div><small>SATELLITES</small><b>{telemetry?.satellites ?? '—'}</b></div></div>
          </section>
          <section className="panel">
            <div className="panel-heading"><div><h3>Destination planner</h3><p>Calculate a route from the selected device GPS and send live audio directions.</p></div><Compass className="muted-icon"/></div>
            <form className="route-form wide" onSubmit={buildRoute}><div className="input-with-icon"><MapPin size={17}/><input value={destination} onChange={e => setDestination(e.target.value)} placeholder="e.g. Queen Elizabeth Central Hospital, Blantyre"/><VoiceInputButton listening={voiceListening} onClick={startVoiceInput}/></div><button className="primary-btn" disabled={routeBusy}>{routeBusy ? 'Searching…' : 'Calculate route'} <Route size={16}/></button></form>
            {voiceListening&&<p className="voice-hint" role="status" aria-live="polite">Listening… say a destination.</p>}
            {voiceError&&<p className="error-text" role="alert">{voiceError}</p>}
            {routeError && <p className="error-text">{routeError}</p>}
            {routeData && <div className="route-result">
              <div className="route-result-top"><div><small>DESTINATION</small><b>{routeData.place}</b></div><div><small>WALKING DISTANCE</small><b>{(routeData.distance / 1000).toFixed(2)} km</b></div><div><small>ESTIMATED WALKING TIME</small><b>{Math.max(1, Math.round(routeData.duration / 60))} min</b></div></div>
              <p className="guidance-note">Route origin: selected device GPS {fmt(routeData.origin[0], 6)}, {fmt(routeData.origin[1], 6)}.</p>
              <div className="guidance-heading"><div><h4>Live ESP32 voice guidance</h4><p>This route is sent automatically; ElevenLabs generates each instruction and the ESP32 plays it as GPS approaches the maneuver.</p></div><AudioLines size={19}/></div>
              <div className="device-guidance">
                <label className="guidance-device">NAVIGATION DEVICE
                  <select value={guidanceDeviceId} onChange={event => { setGuidanceDeviceId(event.target.value); setRouteData(null); setGuidanceError('') }}>
                    {devices.length
                      ? devices.map(device => <option key={device.device_id} value={device.device_id}>{device.name} · {device.device_id}</option>)
                      : <option value="ESP32-NAV-001">ESP32-NAV-001</option>}
                  </select>
                </label>
                <button type="button" className="primary-btn send-guidance" onClick={() => sendGuidanceToDevice()} disabled={guidanceBusy || !routeData.hasLiveOrigin}>
                  <Send size={15}/>{guidanceBusy ? 'Sending route…' : 'Send route again'}
                </button>
                {!routeData.hasLiveOrigin && <p className="guidance-note">This preview used the default map location; live sending requires a GPS fix from the selected device.</p>}
                {guidanceError && <p className="error-text">{guidanceError}</p>}
                {guidanceRoute && <div className={`guidance-status ${guidanceRoute.status}`} role="status" aria-live="polite">
                  <span className="online-dot"/>
                  {guidanceRoute.status === 'pending' && 'Route queued; waiting for the ESP32.'}
                  {guidanceRoute.status === 'in_progress' && `Live guidance active · ${guidanceRoute.current_step || 0} of ${guidanceRoute.steps.length} steps announced.`}
                  {guidanceRoute.status === 'completed' && 'The ESP32 completed this route.'}
                  {guidanceRoute.status === 'cancelled' && 'This route was replaced by a newer route.'}
                  {guidanceRoute.status === 'failed' && 'The ESP32 could not play this route.'}
                </div>}
                <p className="guidance-note">Speech is synthesized securely by ElevenLabs and played through ESP32 GPIO25 and the LM386. Route instructions are currently in English.</p>
              </div>
              <h4 className="route-steps-title">Step-by-step route</h4>
              {routeData.steps.map((step, index) => <div className="step-row" key={`${index}-${step.instruction}`}>
                <span>{index + 1}</span><div>{step.instruction}<small>{index === 0 ? 'Start' : step.distanceToManeuver >= 1000 ? `About ${(step.distanceToManeuver / 1000).toFixed(1)} km to maneuver` : `About ${Math.round(step.distanceToManeuver)} m to maneuver`}</small></div>
              </div>)}
            </div>}
          </section>
        </div>}

        {activeTab === 'obstacles' && <div className="page-stack">
          <div className="page-intro"><div><div className="eyebrow">PROXIMITY SENSING</div><h1>Obstacle monitoring</h1><p className="muted">Monitor HC-SR04 readings and locally triggered warnings.</p></div></div>
          <div className="stats-grid">
            <StatCard icon={Gauge} label="CURRENT DISTANCE" value={telemetry?.distance_cm != null ? `${fmt(telemetry.distance_cm, 1)} cm` : '—'} detail="Latest ultrasonic measurement" tone="blue"/>
            <StatCard icon={AlertTriangle} label="DETECTION STATE" value={telemetry?.obstacle_detected ? 'Obstacle detected' : 'Clear'} detail="Local threshold: 50 cm" tone={telemetry?.obstacle_detected ? 'red' : 'green'} status={{ text: telemetry?.obstacle_detected ? 'ALERT' : 'SAFE', kind: telemetry?.obstacle_detected ? 'bad' : 'good' }}/>
            <StatCard icon={AudioLines} label="AUDIO OUTPUT" value={audioReady ? 'Ready' : 'Unknown'} detail="ESP32 DAC · LM386" tone="purple"/>
          </div>
          <section className="panel">
            <div className="panel-heading"><div><h3>Distance history</h3><p>Recent cloud telemetry samples</p></div><span className="live-tag"><span/> LIVE</span></div>
            <div className="chart-wrap large">{chartData.length ? <ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData}><defs><linearGradient id="distanceFill2" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#38bdf8" stopOpacity={0.25}/><stop offset="100%" stopColor="#38bdf8" stopOpacity={0}/></linearGradient></defs><CartesianGrid stroke="#263247" strokeDasharray="3 3" vertical={false}/><XAxis dataKey="time" tick={{ fill: '#8290a6', fontSize: 11 }} tickLine={false} axisLine={false}/><YAxis tick={{ fill: '#8290a6', fontSize: 11 }} tickLine={false} axisLine={false}/><Tooltip contentStyle={{ background: '#111b2b', border: '1px solid #2b3a50', borderRadius: 10 }}/><Area type="monotone" dataKey="distance" stroke="#38bdf8" strokeWidth={2} fill="url(#distanceFill2)" name="Distance (cm)"/></AreaChart></ResponsiveContainer> : <div className="empty-chart">No distance samples received yet.</div>}</div>
            <div className="threshold-note"><span className="threshold-line"/> Obstacle warning threshold <b>≤ 50 cm</b></div>
          </section>
          <section className="panel"><div className="panel-heading"><div><h3>Recent obstacle alerts</h3><p>Events reported by the ESP32</p></div></div><EventTable events={events.filter(e => e.event_type?.includes('obstacle'))}/></section>
        </div>}

        {activeTab==='events' && <div className="page-stack"><div className="page-intro"><div><div className="eyebrow">SYSTEM AUDIT TRAIL</div><h1>Event history</h1><p className="muted">Review obstacle detections and device status events received by the cloud.</p></div></div><section className="panel"><div className="panel-heading"><div><h3>Recent events</h3><p>Latest 30 device events</p></div><span className="pill neutral">{events.length} RECORDS</span></div><EventTable events={events}/></section></div>}

        {activeTab==='devices' && <div className="page-stack"><div className="page-intro"><div><div className="eyebrow">DEVICE REGISTRY</div><h1>Devices</h1><p className="muted">Register navigation units in Supabase before connecting them.</p></div></div><section className="panel"><div className="panel-heading"><div><h3>Add a device</h3><p>Use the same device ID in the ESP32 firmware.</p></div><RadioTower size={19} className="muted-icon"/></div><form className="device-form" onSubmit={addDevice}><label>Device name<input value={deviceName} onChange={e=>setDeviceName(e.target.value)} maxLength={80} required placeholder="e.g. Main navigation unit"/></label><label>Device ID<input value={deviceId} onChange={e=>setDeviceId(e.target.value)} maxLength={64} required placeholder="e.g. ESP32-UNIT-01"/></label><button className="primary-btn" disabled={deviceBusy}>{deviceBusy?'Adding…':'Add device'} <Plus size={16}/></button></form>{deviceError&&<p className="error-text">{deviceError}</p>}</section><section className="panel"><div className="panel-heading"><div><h3>Registered devices</h3><p>Each device is a row in the shared navigation_devices table.</p></div><span className="pill neutral">{devices.length} DEVICES</span></div>{devicesLoading?<div className="empty-state">Loading registered devices…</div>:devices.length?<div className="table-scroll"><table><thead><tr><th>DEVICE NAME</th><th>DEVICE ID</th><th>DATE ADDED</th></tr></thead><tbody>{devices.map(device=><tr key={device.device_id}><td>{device.name}</td><td>{device.device_id}</td><td>{new Date(device.created_at).toLocaleString()}</td></tr>)}</tbody></table></div>:<div className="empty-state"><RadioTower size={25}/><b>No devices registered</b><span>Add a device above to create its registry entry in Supabase.</span></div>}</section></div>}
      </div>
      <footer className="footer"><span>SMART NAVIGATION MONITORING PLATFORM</span><span><span className={`online-dot ${online?'':'offline'}`}/>{online?'Live data stream active':'Waiting for device connection'}</span></footer>
    </main>
    {toast&&<div className="toast">{toast}</div>}
  </div>
}

function SystemRow({icon:Icon,name,detail,good}) {
  return <div className="system-row"><span className="system-row-icon"><Icon size={17}/></span><div className="system-row-copy"><b>{name}</b><small>{detail}</small></div><span className={`status-check ${good?'good':'warn'}`}>{good?<CheckCircle2 size={17}/>:<Clock3 size={17}/>}</span></div>
}

function EventTable({events}) {
  if (!events.length) return <div className="empty-state"><Activity size={25}/><b>No events recorded yet</b><span>When the ESP32 reports an obstacle or device event, it will appear here.</span></div>
  return <div className="table-scroll"><table><thead><tr><th>EVENT</th><th>DETAILS</th><th>DISTANCE</th><th>TIME</th></tr></thead><tbody>{events.map((e,i)=><tr key={e.id||i}><td><span className={`event-type ${e.event_type?.includes('obstacle')?'alert':'info'}`}>{e.event_type?.replaceAll('_',' ')||'device event'}</span></td><td>{e.message||'—'}</td><td>{e.distance_cm!=null?`${Number(e.distance_cm).toFixed(1)} cm`:'—'}</td><td>{new Date(e.created_at).toLocaleString()}</td></tr>)}</tbody></table></div>
}

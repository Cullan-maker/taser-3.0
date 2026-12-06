/**
 * TASER 7 Tactical Voice Command Engine
 * Implements continuous SpeechRecognition ('sv-SE') with permissions handling,
 * auto-restart resilience, and tactical probability evaluation.
 */

export class TaserVoice {
  constructor(options = {}) {
    this.options = options;
    this.recognition = null;
    this.isListening = false;
    this.isSupported = false;
    this.userExplicitStop = false;
    this._pendingAutoStart = false;
    this._isAutoStarting = false;
    this.restartTimeout = null;
    this._restartAttempts = 0;

    this.onCommand = options.onCommand || null;
    this.onTranscript = options.onTranscript || null;
    this.onStatusChange = options.onStatusChange || null;
    this.onLog = options.onLog || null;
    this.transcriptHistory = [];

    this.init();
  }

  init() {
    const SpeechRecognition = typeof window !== 'undefined'
      ? (window.SpeechRecognition || window.webkitSpeechRecognition)
      : null;

    if (!SpeechRecognition) {
      this.isSupported = false;
      return;
    }

    this.isSupported = true;
    try {
      this.recognition = new SpeechRecognition();
      this.recognition.continuous = true;
      this.recognition.interimResults = false;
      this.recognition.lang = 'sv-SE';
      this.recognition.maxAlternatives = 3;

      this.recognition.onstart = () => {
        this._restartAttempts = 0;
        this._pendingAutoStart = false;
        this._isAutoStarting = false;
        this.notifyStatus(true, 'Lyssnar...');
      };

      this.recognition.onresult = (event) => {
        const lastResultIndex = event.results.length - 1;
        if (lastResultIndex < 0) return;
        const result = event.results[lastResultIndex];
        if (!result || !result[0]) return;

        // Prova alla alternativ (maxAlternatives = 3) och välj första som matchar ett betvingande kommando
        let chosenTranscript = result[0].transcript.trim();
        for (let i = 0; i < result.length; i++) {
          const alt = result[i] && result[i].transcript ? result[i].transcript.trim() : '';
          if (alt && this.matchTranscript(alt).command) {
            chosenTranscript = alt;
            break;
          }
        }
        this.processTranscript(chosenTranscript);
      };

      this.recognition.onerror = (event) => {
        // 'no-speech' and 'aborted' are routine timeouts or WebXR audio transitions; allow onend to recover
        if (event.error === 'no-speech' || event.error === 'aborted') {
          return;
        }

        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          this.isListening = false;
          const wasAuto = this._isAutoStarting;
          this._isAutoStarting = false;
          if (wasAuto) {
            this._pendingAutoStart = true;
            this.notifyStatus(false, 'Väntar...');
            return;
          }
          this.notifyStatus(false, 'Nekad');
          const inIframe = typeof window !== 'undefined' && window.self !== window.top;
          if (inIframe) {
            this.log("<span style='color:#f39c12; font-weight:bold;'>🔒 Preview-iframen blockerar mikrofonen</span> av webbläsarsäkerhetsskäl. Öppna appen direkt i en egen flik eller installera på mobilen för röststyrning.");
          } else {
            this.log("<span style='color:#e74c3c; font-weight:bold;'>Mikrofonbehörighet nekades.</span> Tillåt mikrofon i webbläsaren för röststyrning.");
          }
          return;
        }

        console.warn('[TaserVoice] SpeechRecognition error:', event.error);
        if (event.error === 'network') {
          this.log("<span style='color:#f39c12'>Röstigenkänning nätverksfel. Försöker igen...</span>");
        } else if (event.error === 'audio-capture') {
          // Under WebXR-start kan ljudenheten skifta kortvarigt — låt onend starta om automatiskt
          this.log("<span style='color:#f39c12'>Ljudenhet upptagen/växlar under AR — återansluter röstigenkänning...</span>");
        }
      };

      this.recognition.onend = () => {
        // Auto-restart if user or active WebXR session wants voice active (True Continuous Listening on Mobile & AR)
        if (this.isListening && !this.userExplicitStop) {
          this.scheduleRestart();
        } else {
          this.notifyStatus(false, 'AV');
        }
      };
    } catch (err) {
      console.warn('[TaserVoice] Initialization error:', err);
      this.isSupported = false;
    }
  }

  scheduleRestart() {
    if (!this.isListening || this.userExplicitStop || !this.recognition) return;
    if (this.restartTimeout) clearTimeout(this.restartTimeout);
    // Gentle backoff avoids Android Chrome SpeechRecognition audio-focus hitches during WebXR
    const delays = [900, 1600, 2600, 4200, 6000];
    const delay = delays[Math.min(this._restartAttempts, delays.length - 1)];
    this._restartAttempts++;

    this.restartTimeout = setTimeout(() => {
      this.restartTimeout = null;
      if (!this.isListening || this.userExplicitStop || !this.recognition) return;
      try {
        this.recognition.start();
        this.notifyStatus(true, 'Lyssnar...');
      } catch (e) {
        if (this._restartAttempts < 6) {
          this.scheduleRestart();
        }
      }
    }, delay);
  }

  ensureActive() {
    if (!this.isSupported || !this.recognition) return false;
    if (!this.isListening || this.userExplicitStop) return false;
    if (this.restartTimeout) return true;
    try {
      this.recognition.start();
      this.notifyStatus(true, 'Lyssnar...');
      return true;
    } catch (e) {
      // Redan aktiv eller startar via onend-schemaläggaren
      return true;
    }
  }

  async start(options = {}) {
    if (!this.isSupported || !this.recognition) {
      if (!options.autoStart) {
        this.log("<span style='color:#e74c3c'>Web Speech API stöds inte i denna webbläsare. Använd Chrome eller Safari.</span>");
      }
      return false;
    }

    const isAutoStart = Boolean(options.autoStart);
    this.userExplicitStop = false;
    this._restartAttempts = 0;

    if (this.isListening) {
      return this.ensureActive();
    }

    let micPermState = 'unknown';
    if (typeof navigator !== 'undefined' && navigator.permissions && typeof navigator.permissions.query === 'function') {
      try {
        const permStatus = await navigator.permissions.query({ name: 'microphone' });
        if (permStatus && permStatus.state) micPermState = permStatus.state;
      } catch (_) {}
    }

    if (isAutoStart && micPermState === 'denied') {
      this._pendingAutoStart = false;
      this.notifyStatus(false, 'Nekad');
      return false;
    }

    // Vid automatisk start (autoFromXR eller om mikrofon redan är godkänd) hoppar vi över extra getUserMedia-probe
    const skipGUMProbe = Boolean(options.autoFromXR) || (isAutoStart && micPermState === 'granted');
    if (!skipGUMProbe && typeof navigator !== 'undefined' && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      try {
        this.notifyStatus(false, isAutoStart ? 'Startar...' : 'Begär mikrofon...');
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
      } catch (permErr) {
        if (permErr && (permErr.name === 'NotAllowedError' || permErr.name === 'PermissionDeniedError')) {
          this.isListening = false;
          if (isAutoStart) {
            this._pendingAutoStart = true;
            this.notifyStatus(false, 'Väntar...');
            return false;
          }
          this.notifyStatus(false, 'Nekad');
          const inIframe = typeof window !== 'undefined' && window.self !== window.top;
          if (inIframe) {
            this.log("<span style='color:#f39c12; font-weight:bold;'>🔒 Preview-iframen blockerar mikrofonåtkomst</span> (Permissions-Policy). Öppna URL:en i en ny flik eller i mobilen!");
          } else {
            this.log("<span style='color:#e74c3c; font-weight:bold;'>Mikrofonåtkomst ej godkänd:</span> Tillåt mikrofon i webbläsaren.");
          }
          return false;
        }
        // Övriga probing-fel (t.ex. upptagen ljudenhet): fortsätt och låt SpeechRecognition starta direkt
      }
    }

    try {
      this._isAutoStarting = isAutoStart;
      this._pendingAutoStart = false;
      this.isListening = true;
      this.recognition.start();
      this.notifyStatus(true, 'Lyssnar...');
      this.log("🎙️ <span style='color:#2ecc71; font-weight:bold;'>Röststyrning aktiv ('sv-SE').</span> Betvinga t.ex.: <i>'Polis, stanna!'</i>, <i>'El, el, el!'</i>, <i>'Släpp kniven!'</i>, <i>'Lägg dig på mage!'</i>, <i>'Händerna på ryggen!'</i>, <i>'Korsa benen!'</i>, <i>'Titta åt höger/vänster!'</i>, <i>'Ner på knä!'</i>, <i>'Händerna upp!'</i>.");
      return true;
    } catch (e) {
      if (isAutoStart) {
        this._isAutoStarting = false;
        this.isListening = false;
        this._pendingAutoStart = true;
        this.notifyStatus(false, 'Väntar...');
        return false;
      }
      this.isListening = true;
      this.notifyStatus(true, 'Lyssnar...');
      return true;
    }
  }

  stop() {
    this.userExplicitStop = true;
    this._pendingAutoStart = false;
    this._isAutoStarting = false;
    this.isListening = false;
    this._restartAttempts = 0;
    if (this.restartTimeout) {
      clearTimeout(this.restartTimeout);
      this.restartTimeout = null;
    }
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch (e) {}
    }
    this.notifyStatus(false, 'AV');
    this.log('🎙️ Röststyrning avstängd.');
  }

  toggle() {
    if (this.isListening) {
      this.stop();
      return false;
    } else {
      this.start();
      return true;
    }
  }

  detectMentionedWeapon(lower) {
    if (/(?:kofot(?:en)?|bräckjärn(?:et)?|brytjärn(?:et)?)/i.test(lower)) return 'CROWBAR';
    if (/(?:basebollträ(?:et)?|baseballträ(?:et)?|bollträ(?:et)?|slagträ(?:et)?|trä(?:et)?)/i.test(lower)) return 'BASEBALL_BAT';
    if (/(?:hammare(?:n)?|slägge|slägga(?:n)?)/i.test(lower)) return 'HAMMER';
    if (/(?:yxa(?:n)?|handyxa(?:n)?)/i.test(lower)) return 'AXE';
    if (/(?:batong(?:en)?|järnrör(?:et)?|rör(?:et)?|påk(?:en)?)/i.test(lower)) return 'BATON';
    if (/(?:kniv(?:en)?|blad(?:et)?)/i.test(lower)) return 'KNIFE';
    return null;
  }

  matchTranscript(transcript) {
    if (!transcript) return { command: null, raw: '', mentionedWeapon: null };
    const raw = String(transcript).trim();
    const lower = raw.toLowerCase();
    const mentionedWeapon = this.detectMentionedWeapon(lower);

    // --- 1. VAPENKOMMANDON VIA RÖST (Osäkra, Säkra, Avfyra, Ladda om) ---
    // Kontrollera "osäkra" FÖRE "säkra" så "osäkra" aldrig misstolkas som "säkra"
    const isOsakra = /\b(?:osäkra|osäkrat|osäkra\s+vapnet|avlägsna\s+säkring)\b/i.test(lower);
    const isSakra = !isOsakra && /\b(?:säkra|säkrat|säkra\s+vapnet|sätt\s+på\s+säkring)\b/i.test(lower);

    // Varningsrop om skott ("Stanna annars skjuter jag!", "Jag skjuter!", "Sista varningen!") får INTE råka avfyra vapnet
    const isVarningSkjuter =
      /(?:annars\s+(?:skjuter|använder)\s+jag|jag\s+skjuter|kommer\s+(?:att\s+)?skjuta|sista\s+varning(?:en)?|varnar\s+dig)/i.test(lower);

    const isAvfyra = !isVarningSkjuter &&
      !/skjut\s+inte/i.test(lower) &&
      /\b(?:avfyra|skjut|eld)\b/i.test(lower);

    const isLaddaOm = /\b(?:ladda\s+om|omladda|omladdning|byt\s+kassett|ny\s+kassett)\b/i.test(lower) ||
      (lower === 'ladda');

    // --- 2. TAKTISKA SCENARIO TRIGGERS ---
    const regexStartScenario = /(?:starta|påbörja|aktivera|kör)\s+(?:angrepp|scenario|anfall)|(?:kom\s+då|kör\s+igång)/i;
    const isStartScenario = regexStartScenario.test(lower) ||
      lower.includes('starta angrepp') ||
      lower.includes('starta scenario') ||
      lower.includes('starta anfall');

    const regexStopScenario = /(?:stoppa|avbryt|pausa)\s+(?:angrepp|scenario|anfall)|procedur(?:fas)?/i;
    const isStopScenario = regexStopScenario.test(lower) ||
      lower.includes('stoppa angrepp') ||
      lower.includes('avbryt angrepp') ||
      lower.includes('procedurfas');

    // --- 3. VARNINGSROP FÖRE SKOTT (Svensk polisiär terminologi) ---
    const isVarningEl = /\bel(?:\s*[,!.\-]+\s*el|\s+el)+\b/i.test(lower) ||
      /^el[!.,\s]*$/i.test(lower) ||
      /\btaser(?:\s*[,!.\-]+\s*taser|\s+taser)?\b/i.test(lower) ||
      /\bel\s*vapen\b/i.test(lower);

    const regexElchock = /(?:jag\s+har\s+(?:ett\s+|en\s+)?)?(?:el[- ]?chock(?:s)?(?:[- ]?vapen)?|el[- ]?vapen)/i;
    const isElchockVapen = regexElchock.test(lower) ||
      lower.includes('elchock') ||
      lower.includes('elvapen');

    const regexBeredd = /(?:jag\s+är\s+)?(?:bered[dt]|berädd|berad|redo)(?:\s+(?:på|att))?(?:\s+använda)?(?:\s+(?:det|den))?/i;
    const isBeredd = (regexBeredd.test(lower) && (lower.includes('använda') || lower.includes('det') || lower.includes('den') || lower.includes('bered') || lower.includes('berädd'))) ||
      /(?:använda\s+(?:det|den))/i.test(lower) ||
      (lower.includes('beredd') && lower.includes('använda')) ||
      (lower.includes('redo') && lower.includes('använda'));

    // --- 4. BETVINGANDE BEFALLNINGAR (Svensk polisiär betvingan) ---
    const isLaggDigPaMage =
      /(?:lägg|lagg|ligg|rulla|vänd)\s+(?:dig|er)(?:\s+(?:ner|platt|över))?\s+på\s+mag(?:e|en)/i.test(lower) ||
      /(?:ner\s+på\s+mag(?:e|en)|platt\s+på\s+mag(?:e|en)|^\s*på\s+mag(?:e|en)\b)/i.test(lower);

    const isLaggDigNer = !isLaggDigPaMage && (
      /(?:lägg|lagg|ligg)\s+(?:dig|er)(?:\s+(?:ner|platt|på\s+marken|på\s+golvet))?/i.test(lower) ||
      /(?:ner\s+på\s+(?:marken|golvet)|på\s+(?:marken|golvet)\s+nu|ligg\s+(?:ner|kvar|still)|stanna\s+kvar\s+på\s+marken)/i.test(lower)
    );

    const isKorsaBenen =
      /(?:korsa\s+(?:dina\s+)?(?:ben(?:en)?|fötter(?:na)?|vrister(?:na)?|anklar(?:na)?)|lägg\s+(?:dina\s+)?(?:ben(?:en)?|fötter(?:na)?)\s+i\s+kors|ben(?:en)?\s+i\s+kors)/i.test(lower);

    const isTittaAtHoger =
      /(?:titta|se|kolla|vrid\s+huvud(?:et)?|vänd\s+huvud(?:et)?|blicka)\s+(?:åt\s+|till\s+)?höger/i.test(lower) ||
      /\btitta\s+bort\b/i.test(lower);

    const isTittaAtVanster =
      /(?:titta|se|kolla|vrid\s+huvud(?:et)?|vänd\s+huvud(?:et)?|blicka)\s+(?:åt\s+|till\s+)?vänster/i.test(lower);

    const isTittaRaktFram =
      /(?:titta|se|kolla)\s+(?:rakt\s+fram|framåt|på\s+mig)/i.test(lower);

    const isStallDigUpp =
      /(?:ställ\s+dig\s+upp|res\s+dig(?:\s+upp)?|upp\s+på\s+fötter(?:na)?|stå\s+upp)/i.test(lower);

    const isNerPaKna = /(?:ner\s+på\s+knä|gå\s+ner\s+på\s+knä|sätt\s+dig\s+(?:ner|på\s+knä)|sitt\s+ner|på\s+knä\s+nu)/i.test(lower);

    const dropVerb = /(?:släpp[a]?|slapp[a]?|lägg\s+ner|lagg\s+ner|kasta(?:\s+ifrån\s+dig)?|släng(?:\s+ifrån\s+dig)?|lämna(?:\s+ifrån\s+dig)?|ner\s+med)/i;
    const anyWeaponWord = /(?:vapn(?:et)?|vapen|tillhygg(?:et|e)?|kofot(?:en)?|bräckjärn(?:et)?|brytjärn(?:et)?|basebollträ(?:et)?|baseballträ(?:et)?|bollträ(?:et)?|slagträ(?:et)?|batong(?:en)?|hammare(?:n)?|slägge|slägga(?:n)?|yxa(?:n)?|handyxa(?:n)?|järnrör(?:et)?|rör(?:et)?|flaska(?:n)?|skiten|det\s+(?:där|genast|nu|omedelbart)|den)/i;

    const isSlappKniven = dropVerb.test(lower) && /(?:kniv(?:en)?|blad(?:et)?)/i.test(lower);
    const isSlappVapnet = !isSlappKniven && (
      (dropVerb.test(lower) && anyWeaponWord.test(lower)) ||
      /^(?:släpp|slapp|kasta|släng|lägg\s+ner)(?:\s+(?:det|den|allting|allt|genast|nu|omedelbart))?[!.,\s]*$/i.test(lower)
    );

    const isHandernaPaRyggen =
      /(?:händerna\s+(?:på|bakom)\s+(?:ryggen|huvudet|nacken)|(?:lägg|sätt|för|håll)\s+(?:dina\s+)?händerna\s+(?:på|bakom)\s*(?:ryggen|huvudet|nacken)?|vänd\s+dig\s+om)/i.test(lower);

    const isHandernaUpp = !isHandernaPaRyggen && (
      /(?:händerna\s+(?:upp|i\s+vädret|synliga|där\s+jag\s+ser)|upp\s+med\s+händerna|sträck\s+upp\s+händerna|visa\s+(?:mig\s+)?(?:dina\s+)?händerna|ta\s+ut\s+händerna\s+ur\s+fickorna|håll\s+händerna\s+synliga)/i.test(lower)
    );

    const isRorDigInte =
      /(?:rör\s+dig\s+inte|stå\s+(?:helt\s+)?still(?:a)?|frys|inte\s+ett\s+(?:enda\s+)?steg(?:\s+till)?|stanna\s+där\s+du\s+är|bliv\s+stående|ligg\s+stilla)/i.test(lower);

    const isBacka =
      /(?:backa(?:\s+undan|\s+nu)?|gå\s+bakåt|ta\s+(?:ett\s+|två\s+)?steg\s+(?:bakåt|tillbaka)|håll\s+avstånd(?:et)?|kom\s+inte\s+närmare|stanna\s+på\s+avstånd|håll\s+dig\s+borta)/i.test(lower);

    const isLugnaNerDig =
      /(?:lugna\s+ner\s+dig|ta\s+det\s+lugnt|slappna\s+av|det\s+är\s+över|gör\s+som\s+jag\s+säger|lyssna\s+på\s+mig|ingen\s+behöver\s+(?:bli\s+skadad|skadas)|prata\s+med\s+mig|vi\s+kan\s+lösa\s+(?:det|detta))/i.test(lower);

    const isPolisStanna =
      /\bpolis[,!.\s]+(?:stanna|stopp|sluta|stå\s+still|lägg\s+av|avbryt)\b/i.test(lower) ||
      /(?:här\s+är\s+polisen|det\s+är\s+polisen|polisen\s+här)/i.test(lower) ||
      (lower.includes('polis') && /\b(?:stanna|stopp|sluta|halt)\b/i.test(lower));

    const isStanna = !isPolisStanna &&
      /\b(?:stanna|stopp|halt|sluta(?:\s+genast|\s+nu)?|lägg\s+av|avbryt)\b/i.test(lower);

    let command = null;

    // Evaluera i tydlig taktisk prioriteringsordning
    if (isStartScenario) {
      command = 'STARTA_ANGREPP';
    } else if (isStopScenario) {
      command = 'STOPPA_ANGREPP';
    } else if (isAvfyra) {
      command = 'VAPEN_AVFYRA';
    } else if (isOsakra) {
      command = 'VAPEN_OSAKRA';
    } else if (isSakra) {
      command = 'VAPEN_SAKRA';
    } else if (isLaddaOm) {
      command = 'VAPEN_LADDA_OM';
    } else if (isElchockVapen && isBeredd) {
      command = 'VARNING_FULL';
    } else if (isVarningEl) {
      command = 'VARNING_EL';
    } else if (isVarningSkjuter) {
      command = 'VARNING_SKJUTER';
    } else if (isElchockVapen) {
      command = 'VARNING_ELCHOCKVAPEN';
    } else if (isBeredd) {
      command = 'VARNING_BEREDD';
    } else if (isLaggDigPaMage) {
      command = 'LAGG_DIG_PA_MAGE';
    } else if (isLaggDigNer) {
      command = 'LAGG_DIG_NER';
    } else if (isKorsaBenen) {
      command = 'KORSA_BENEN';
    } else if (isTittaAtHoger) {
      command = 'TITTA_AT_HOGER';
    } else if (isTittaAtVanster) {
      command = 'TITTA_AT_VANSTER';
    } else if (isTittaRaktFram) {
      command = 'TITTA_RAKT_FRAM';
    } else if (isStallDigUpp) {
      command = 'STALL_DIG_UPP';
    } else if (isNerPaKna) {
      command = 'NER_PA_KNA';
    } else if (isSlappKniven) {
      command = 'SLAPP_KNIVEN';
    } else if (isSlappVapnet) {
      command = 'SLAPP_VAPNET';
    } else if (isHandernaPaRyggen) {
      command = 'HANDERNA_PA_RYGGEN';
    } else if (isHandernaUpp) {
      command = 'HANDERNA_UPP';
    } else if (isRorDigInte) {
      command = 'ROR_DIG_INTE';
    } else if (isBacka) {
      command = 'BACKA';
    } else if (isPolisStanna) {
      command = 'POLIS_STANNA';
    } else if (isLugnaNerDig) {
      command = 'LUGNA_NER_DIG';
    } else if (isStanna) {
      command = 'STANNA';
    }

    return { command, raw, mentionedWeapon };
  }

  classifyCommand(command) {
    if (!command) return 'speech';
    if (command.startsWith('VARNING_')) return 'warning';
    if (command.startsWith('VAPEN_') || command === 'STARTA_ANGREPP' || command === 'STOPPA_ANGREPP') return 'weapon';
    return 'command';
  }

  getTranscriptHistory() {
    return this.transcriptHistory.slice();
  }

  clearTranscriptHistory() {
    this.transcriptHistory = [];
  }

  processTranscript(transcript) {
    if (!transcript) return null;
    const match = this.matchTranscript(transcript);
    if (!match.raw) return null;

    const now = Date.now();
    const d = new Date(now);
    const pad2 = (n) => String(n).padStart(2, '0');
    const entry = {
      id: `${now}-${this.transcriptHistory.length + 1}`,
      timestamp: now,
      isoTime: `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`,
      text: match.raw,
      command: match.command,
      category: this.classifyCommand(match.command),
      mentionedWeapon: match.mentionedWeapon
    };
    this.transcriptHistory.push(entry);
    if (this.transcriptHistory.length > 250) {
      this.transcriptHistory.shift();
    }

    this.log(`🗣️ Polisen: <i>"${match.raw}"</i>`);

    if (typeof this.onTranscript === 'function') {
      this.onTranscript(entry);
    }

    if (match.command && typeof this.onCommand === 'function') {
      this.onCommand(match.command, match.raw, { mentionedWeapon: match.mentionedWeapon });
    }
    return match;
  }

  simulateCommand(commandStr) {
    return this.processTranscript(commandStr);
  }

  notifyStatus(active, label) {
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange(active, label);
    }
  }

  log(msg) {
    if (typeof this.onLog === 'function') {
      this.onLog(msg);
    }
  }
}

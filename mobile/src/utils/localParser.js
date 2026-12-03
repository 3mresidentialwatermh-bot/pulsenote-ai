/**
 * On-device AI Natural Language Parser for Offline-First Mobile Operation.
 * Accurately extracts title, scheduledAt, multiTimes, priority, category, repeatRule,
 * actionLink, locationTrigger, and requireProof directly on the phone.
 */
export function getLocalRepeatRuleMeta(repeatRule) {
  if (!repeatRule || repeatRule === 'none') {
    return { isRecurring: false, intervalMs: 0, label: 'One-time' };
  }
  if (repeatRule === 'hourly' || repeatRule === 'every_1_hours') {
    return { isRecurring: true, intervalMs: 3600 * 1000, label: 'Every 1 hour' };
  }
  if (repeatRule === 'daily' || repeatRule === 'every_1_days') {
    return { isRecurring: true, intervalMs: 24 * 3600 * 1000, label: 'Every day' };
  }
  if (repeatRule === 'weekly' || repeatRule === 'every_1_weeks') {
    return { isRecurring: true, intervalMs: 7 * 24 * 3600 * 1000, label: 'Every week' };
  }

  const customMatch = repeatRule.match(/^every_(\d+)_(seconds|minutes|hours|days|weeks)$/);
  if (customMatch) {
    const count = parseInt(customMatch[1], 10);
    const unit = customMatch[2];
    const multipliers = {
      seconds: 1000,
      minutes: 60 * 1000,
      hours: 3600 * 1000,
      days: 24 * 3600 * 1000,
      weeks: 7 * 24 * 3600 * 1000
    };
    const singularUnit = unit.replace(/s$/, '');
    return {
      isRecurring: true,
      intervalMs: count * (multipliers[unit] || 60000),
      label: `Every ${count} ${count === 1 ? singularUnit : unit}`
    };
  }
  return { isRecurring: false, intervalMs: 0, label: repeatRule };
}

function normalizeUnit(rawUnit) {
  const u = (rawUnit || '').toLowerCase();
  if (u.startsWith('s')) return 'seconds';
  if (u.startsWith('m')) return 'minutes';
  if (u.startsWith('h')) return 'hours';
  if (u.startsWith('d')) return 'days';
  if (u.startsWith('w')) return 'weeks';
  return 'hours';
}

function normalizeSpokenNumbers(text) {
  const wordToNum = {
    one: '1', a: '1', an: '1',
    two: '2', three: '3', four: '4', five: '5',
    six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
    eleven: '11', twelve: '12', thirteen: '13', fourteen: '14',
    fifteen: '15', twenty: '20', twentyfive: '25', 'twenty-five': '25',
    thirty: '30', forty: '40', 'forty-five': '45', fifty: '50', sixty: '60'
  };

  let normalized = text
    // 0. Normalize dotted a.m. / p.m. -> am / pm, and o'clock -> ''
    .replace(/\ba\.?\s*m\.?(?=\b|\s|$|[.,!?])/gi, 'am')
    .replace(/\bp\.?\s*m\.?(?=\b|\s|$|[.,!?])/gi, 'pm')
    .replace(/\bo['’]?clock\b/gi, '')
    // 0b. Normalize "half an hour" / "half hour" / "quarter hour"
    .replace(/\bhalf\s+(?:an?\s+)?hour\b/gi, '30 minutes')
    .replace(/\bquarter\s+(?:of\s+)?(?:an?\s+)?hour\b/gi, '15 minutes')
    // 0c. Normalize "1.5 hours" -> "90 minutes", "2.5 hours" -> "150 minutes"
    .replace(/\b(\d+)\.5\s*(h|hr|hrs|hour|hours)\b/gi, (_, h) => `${parseInt(h, 10) * 60 + 30} minutes`)
    // 1. Convert dot-separated clock times like "7.30" or "7.30 pm" into "7:30" (only valid minutes 00-59)
    .replace(/\b(\d{1,2})\.([0-5]\d)\b/g, '$1:$2')
    // 2. Convert space-separated spoken clock times like "at 7 30" or "by 7 30" into "at 7:30"
    .replace(/\b(at|by|for|around|alarm|sharp)\s+(\d{1,2})\s+([0-5]\d)\b/gi, '$1 $2:$3')
    // 3. Convert spoken "seven thirty" into "7:30"
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(fifteen|twenty|thirty|forty|forty-five|fifty)\b/gi,
      (_, h, m) => `${wordToNum[h.toLowerCase()]}:${wordToNum[m.toLowerCase()]}`
    );

  // 4. Convert spoken numbers before time units ("one hour" -> "1 hour", "three hours" -> "3 hours")
  return normalized.replace(
    /\b(forty-five|twenty-five|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|sixty|an|a)\b(?=\s+(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|am|pm|baje)\b)/gi,
    (m) => wordToNum[m.toLowerCase()] || m
  );
}

function detectDayOffset(text, referenceDate) {
  if (/\bday\s+after\s+tomorrow\b/i.test(text)) {
    return { dayOffset: 2, matchedDay: 'day after tomorrow' };
  }
  if (/\btomorrow\b/i.test(text)) {
    return { dayOffset: 1, matchedDay: 'tomorrow' };
  }
  if (/\btoday\b|\btonight\b/i.test(text)) {
    return { dayOffset: 0, matchedDay: /\btonight\b/i.test(text) ? 'tonight' : 'today' };
  }
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const wdMatch = text.match(/\b(?:on\s+|next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
  if (wdMatch) {
    const targetDay = weekdays.indexOf(wdMatch[1].toLowerCase());
    const currentDay = referenceDate.getDay();
    let diff = targetDay - currentDay;
    if (diff <= 0) diff += 7;
    return { dayOffset: diff, matchedDay: wdMatch[0] };
  }
  return { dayOffset: null, matchedDay: '' };
}

function detectPeriodHint(text) {
  if (/\b(morning|subah)\b/i.test(text)) return 'morning';
  if (/\b(afternoon|dopahar)\b/i.test(text)) return 'afternoon';
  if (/\b(evening|tonight|night|shaam|raat)\b/i.test(text)) return 'evening';
  if (/\bnoon\b/i.test(text)) return 'noon';
  if (/\bmidnight\b/i.test(text)) return 'midnight';
  return null;
}

function parseRelativeDuration(text, referenceDate) {
  // 1. Compound duration: "in 1 hour 30 minutes" or "after 2 hours and 15 mins"
  const compoundMatch = text.match(
    /\b(?:in|after)\s+(\d+)\s*(?:h|hr|hrs|hour|hours)\s*(?:and\s+)?(\d+)\s*(?:m|min|mins|minute|minutes)\b/i
  );
  if (compoundMatch) {
    const hrs = parseInt(compoundMatch[1], 10);
    const mins = parseInt(compoundMatch[2], 10);
    const ms = (hrs * 60 + mins) * 60 * 1000;
    return {
      date: new Date(referenceDate.getTime() + ms),
      matchedText: compoundMatch[0]
    };
  }

  // 2. Standard relative duration: "in 1 hour", "in 5 minutes", "after 20 seconds", "in 2 days"
  const relMatch = text.match(
    /\b(?:in|after)\s+(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\b/i
  );
  if (relMatch) {
    const count = parseInt(relMatch[1], 10);
    const unit = normalizeUnit(relMatch[2]);
    const meta = getLocalRepeatRuleMeta(`every_${count}_${unit}`);
    return {
      date: new Date(referenceDate.getTime() + meta.intervalMs),
      matchedText: relMatch[0]
    };
  }

  // 3. Trailing "X hours after" / "30 minutes later"
  const trailingMatch = text.match(
    /\b(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\s+(?:after|later|from\s+now)\b/i
  );
  if (trailingMatch) {
    const count = parseInt(trailingMatch[1], 10);
    const unit = normalizeUnit(trailingMatch[2]);
    const meta = getLocalRepeatRuleMeta(`every_${count}_${unit}`);
    return {
      date: new Date(referenceDate.getTime() + meta.intervalMs),
      matchedText: trailingMatch[0]
    };
  }

  return null;
}

function parseExplicitClockTime(text, referenceDate) {
  const { dayOffset, matchedDay } = detectDayOffset(text, referenceDate);
  const periodHint = detectPeriodHint(text);

  // Match:
  // - "at/by/for/around/sharp 7:30 am/pm" or "at 7" or "7 baje"
  // - "7:30" or "19:30" or "7:30pm"
  // - "7 am" / "7pm"
  const strictClockRegex =
    /\b(?:(?:at|by|for|around|sharp|alarm)\s+(\d{1,2})(?::([0-5]\d))?(?:\s*(am|pm))?(?!\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|times|ml|mg|kg|km)\b)|(\d{1,2}):([0-5]\d)(?:\s*(am|pm))?|(\d{1,2})(?::([0-5]\d))?\s*(am|pm)|(\d{1,2})(?::([0-5]\d))?\s*baje)\b/i;

  const m = text.match(strictClockRegex);

  // Handle period-only phrases like "tomorrow morning", "tonight", "at noon", "at midnight" with no digits
  if (!m) {
    if (periodHint || dayOffset !== null) {
      const candidate = new Date(referenceDate);
      if (periodHint === 'morning') candidate.setHours(8, 0, 0, 0);
      else if (periodHint === 'noon') candidate.setHours(12, 0, 0, 0);
      else if (periodHint === 'afternoon') candidate.setHours(14, 0, 0, 0);
      else if (periodHint === 'evening') candidate.setHours(19, 0, 0, 0);
      else if (periodHint === 'midnight') candidate.setHours(0, 0, 0, 0);
      else candidate.setHours(9, 0, 0, 0);

      if (dayOffset !== null && dayOffset > 0) {
        candidate.setDate(candidate.getDate() + dayOffset);
      } else if (candidate.getTime() <= referenceDate.getTime()) {
        candidate.setDate(candidate.getDate() + 1);
      }
      const label = [matchedDay, periodHint].filter(Boolean).join(' ') || 'scheduled time';
      return { date: candidate, matchedText: label };
    }
    return null;
  }

  const hoursRaw = m[1] || m[4] || m[7] || m[10];
  const minsRaw = m[2] || m[5] || m[8] || m[11] || '0';
  const meridiemRaw = m[3] || m[6] || m[9] || null;

  let hours = parseInt(hoursRaw, 10);
  const mins = parseInt(minsRaw, 10);
  let meridiem = meridiemRaw ? meridiemRaw.toLowerCase() : null;

  if (isNaN(hours) || hours > 23) return null;

  // Apply explicit morning / afternoon / evening / night hint when AM/PM was omitted!
  if (!meridiem && hours <= 12 && periodHint) {
    if (periodHint === 'morning') {
      meridiem = 'am';
    } else if (periodHint === 'afternoon' || periodHint === 'evening' || periodHint === 'noon') {
      meridiem = 'pm';
    } else if (periodHint === 'midnight') {
      meridiem = 'am';
    }
  }

  // Case 1: Explicit AM/PM (or inferred from morning/evening/afternoon/night)
  if (meridiem) {
    if (meridiem === 'pm' && hours < 12) hours += 12;
    if (meridiem === 'am' && hours === 12) hours = 0;

    const candidate = new Date(referenceDate);
    candidate.setHours(hours, mins, 0, 0);
    if (dayOffset !== null && dayOffset > 0) {
      candidate.setDate(referenceDate.getDate() + dayOffset);
    } else if (candidate.getTime() <= referenceDate.getTime()) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return { date: candidate, matchedText: m[0] };
  }

  // Case 2: 24-hour clock time (13:00 - 23:59 or 00:xx)
  if (hours >= 13 || hours === 0) {
    const candidate = new Date(referenceDate);
    candidate.setHours(hours, mins, 0, 0);
    if (dayOffset !== null && dayOffset > 0) {
      candidate.setDate(referenceDate.getDate() + dayOffset);
    } else if (candidate.getTime() <= referenceDate.getTime()) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return { date: candidate, matchedText: m[0] };
  }

  // Case 3: Bare 12-hour clock time without AM/PM and without morning/evening (e.g. "at 7:30" or "tomorrow at 9")
  if (dayOffset !== null && dayOffset > 0) {
    // User explicitly said "tomorrow at 9" -> set directly on target day (avoid double-shifting!)
    const candidate = new Date(referenceDate);
    candidate.setDate(referenceDate.getDate() + dayOffset);
    // Reasonable default for bare tomorrow hours: 1..5 -> PM (afternoon), 6..12 -> AM (morning) unless evening hint
    const resolvedHour = hours >= 1 && hours <= 5 ? hours + 12 : hours;
    candidate.setHours(resolvedHour, mins, 0, 0);
    return { date: candidate, matchedText: m[0] };
  }

  // Otherwise pick whichever upcoming occurrence (AM or PM) comes soonest within the next 12 hours
  const amDate = new Date(referenceDate);
  amDate.setHours(hours === 12 ? 0 : hours, mins, 0, 0);
  if (amDate.getTime() <= referenceDate.getTime()) {
    amDate.setDate(amDate.getDate() + 1);
  }

  const pmDate = new Date(referenceDate);
  pmDate.setHours(hours === 12 ? 12 : hours + 12, mins, 0, 0);
  if (pmDate.getTime() <= referenceDate.getTime()) {
    pmDate.setDate(pmDate.getDate() + 1);
  }

  const chosen = amDate.getTime() < pmDate.getTime() ? amDate : pmDate;
  return { date: chosen, matchedText: m[0] };
}

function parseMultiTimesSchedule(text, referenceDate) {
  let slots = [];
  let matchedPhrases = [];

  const freqMatch = text.match(/\b(twice|two\s+times|three\s+times|four\s+times|(\d)\s*times)\s+(?:a\s+day|per\s+day|daily|in\s+a\s+day)\b/i);
  if (freqMatch) {
    matchedPhrases.push(freqMatch[0]);
    const rawWord = freqMatch[1].toLowerCase();
    let count = parseInt(freqMatch[2] || '0', 10);
    if (!count) {
      if (rawWord.startsWith('tw')) count = 2;
      else if (rawWord.startsWith('th')) count = 3;
      else if (rawWord.startsWith('fo')) count = 4;
    }
    if (count === 2) slots = ['09:00', '21:00'];
    else if (count === 3) slots = ['09:00', '14:00', '20:00'];
    else if (count >= 4) slots = ['08:00', '12:00', '16:00', '20:00'];
  }

  const multiClockRegex = /\b(\d{1,2}):([0-5]\d)(?:\s*(am|pm))?|\b(\d{1,2})\s*(am|pm)\b/gi;
  const clockMatches = [...text.matchAll(multiClockRegex)];
  if (clockMatches.length >= 2) {
    const explicitSlots = [];
    for (const cm of clockMatches) {
      matchedPhrases.push(cm[0]);
      let h = parseInt(cm[1] || cm[4], 10);
      const mins = parseInt(cm[2] || '0', 10);
      const mer = (cm[3] || cm[5] || '').toLowerCase();
      if (mer === 'pm' && h < 12) h += 12;
      if (mer === 'am' && h === 12) h = 0;
      if (h >= 0 && h <= 23) {
        const hh = String(h).padStart(2, '0');
        const mm = String(mins).padStart(2, '0');
        if (!explicitSlots.includes(`${hh}:${mm}`)) {
          explicitSlots.push(`${hh}:${mm}`);
        }
      }
    }
    if (explicitSlots.length >= 2) {
      slots = explicitSlots;
    }
  }

  if (slots.length < 2) return null;

  const scheduledDates = slots
    .map((slot) => {
      const [h, m] = slot.split(':').map(Number);
      const d = new Date(referenceDate);
      d.setHours(h, m, 0, 0);
      if (d.getTime() <= referenceDate.getTime()) {
        d.setDate(d.getDate() + 1);
      }
      return { slot, date: d, iso: d.toISOString() };
    })
    .sort((a, b) => a.date.getTime() - b.date.getTime());

  return {
    slots,
    scheduledDates,
    matchedPhrases
  };
}

export function parseReminderLocally(rawText, referenceDate = new Date()) {
  const input = normalizeSpokenNumbers((rawText || '').trim());
  if (!input) {
    return {
      title: 'Untitled Reminder',
      scheduledAt: new Date(referenceDate.getTime() + 60 * 1000).toISOString(),
      priority: 'medium',
      category: 'general',
      repeatRule: 'none',
      repeatLabel: 'One-time',
      actionLink: '',
      locationTrigger: '',
      assignedToEmail: '',
      requireProof: false,
      parsedTimeText: 'in 1 minute (default)'
    };
  }

  let priority = 'medium';
  let requireProof = false;
  if (/\b(urgent|asap|important|critical|high priority|immediately|must|wake)\b/i.test(input)) {
    priority = 'high';
    requireProof = true;
  } else if (/\b(low priority|whenever|optional|someday)\b/i.test(input)) {
    priority = 'low';
  }

  // Category detection
  let category = 'general';
  if (/\b(water|hydrate|drink|vitamin|medicine|pill|workout|gym|walk|stretch|doctor|dentist|sleep|health|run|yoga)\b/i.test(input)) {
    category = 'health';
  } else if (/\b(tax|invoice|bill|rent|bank|pay|payment|salary|budget|subscription|loan|emi|finance)\b/i.test(input)) {
    category = 'finance';
  } else if (/\b(client|meeting|zoom|report|project|deadline|email|boss|team|standup|proposal|contract|slack|deploy|server|code|work)\b/i.test(input)) {
    category = 'work';
  } else if (/\b(mom|dad|wife|husband|birthday|anniversary|grocery|milk|buy|shop|call|clean|home|dinner|family)\b/i.test(input)) {
    category = 'personal';
  }

  // Smart entities
  let actionLink = '';
  const urlMatch = input.match(/https?:\/\/[^\s]+/i);
  const phoneMatch = input.match(/(?:\+?\d[\d\-\s]{7,14}\d)/);
  if (urlMatch) {
    actionLink = urlMatch[0];
  } else if (phoneMatch) {
    actionLink = `tel:${phoneMatch[0].replace(/[\s\-]/g, '')}`;
  } else if (/\b(zoom|meet|teams|standup|video call)\b/i.test(input)) {
    actionLink = 'https://meet.google.com/new';
  }

  let locationTrigger = '';
  const locMatch = input.match(/\b(?:when\s+i\s+(?:reach|arrive\s+at|get\s+to)|near|at\s+the)\s+([a-zA-Z0-9\s]{3,22}?)(?:\b(?:in|at|every|tomorrow|today|$))/i);
  if (locMatch && locMatch[1]) {
    const candidate = locMatch[1].trim();
    if (!/^(morning|evening|night|noon|moment)$/i.test(candidate)) {
      locationTrigger = candidate;
    }
  }

  let assignedToEmail = '';
  const emailMatch = input.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  if (emailMatch) {
    assignedToEmail = emailMatch[1];
  }

  // Recurrence detection
  let repeatRule = 'none';
  let matchedRepeatPhrase = '';

  const intervalRegex = /\b(?:every|each|repeat\s+every)\s+(\d+)?\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks)\b/i;
  const afterRepeatRegex = /\b(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)\s+after\b/i;

  const intervalMatch = input.match(intervalRegex);
  const afterMatch = input.match(afterRepeatRegex);

  if (intervalMatch) {
    const count = intervalMatch[1] ? parseInt(intervalMatch[1], 10) : 1;
    const unit = normalizeUnit(intervalMatch[2]);
    repeatRule = `every_${count}_${unit}`;
    matchedRepeatPhrase = intervalMatch[0];
  } else if (/\b(hourly|every hour)\b/i.test(input)) {
    repeatRule = 'every_1_hours';
    matchedRepeatPhrase = (input.match(/\b(hourly|every hour)\b/i) || [''])[0];
  } else if (/\b(every day|daily|each day)\b/i.test(input)) {
    repeatRule = 'daily';
    matchedRepeatPhrase = (input.match(/\b(every day|daily|each day)\b/i) || [''])[0];
  } else if (/\b(every week|weekly|each week)\b/i.test(input)) {
    repeatRule = 'weekly';
    matchedRepeatPhrase = (input.match(/\b(every week|weekly|each week)\b/i) || [''])[0];
  } else if (afterMatch && /\b(repeat|repeating|again)\b/i.test(input)) {
    const count = parseInt(afterMatch[1], 10);
    const unit = normalizeUnit(afterMatch[2]);
    repeatRule = `every_${count}_${unit}`;
    matchedRepeatPhrase = afterMatch[0];
  }

  const repeatMeta = getLocalRepeatRuleMeta(repeatRule);
  const inputWithoutRepeat = matchedRepeatPhrase
    ? input.replace(matchedRepeatPhrase, ' ')
    : input;

  let scheduledDate = null;
  let parsedTimeText = '';
  let cleanedTitle = inputWithoutRepeat;
  let multiTimes = [];

  // 1. Check multi-time schedule ("3 times a day", "at 9 AM, 2 PM and 8 PM")
  const multiSchedule = parseMultiTimesSchedule(inputWithoutRepeat, referenceDate);

  // 2. Check relative duration ("in 1 hour", "in 1 hour 30 minutes", "in half an hour", "after 15 minutes")
  const relDuration = parseRelativeDuration(inputWithoutRepeat, referenceDate);

  // 3. Check explicit clock time ("tomorrow morning at 7", "at 5 p.m.", "by 7.30", "at 7 in the evening")
  const explicitClock = parseExplicitClockTime(inputWithoutRepeat, referenceDate);

  if (multiSchedule) {
    scheduledDate = multiSchedule.scheduledDates[0].date;
    multiTimes = multiSchedule.slots;
    repeatRule = 'daily';
    parsedTimeText = `${multiSchedule.slots.length}x Daily (${multiSchedule.slots.join(', ')})`;
    for (const phrase of multiSchedule.matchedPhrases) {
      cleanedTitle = cleanedTitle.replace(phrase, ' ');
    }
    cleanedTitle = cleanedTitle.replace(/\b(at|and|on|by)\b/gi, ' ').trim();
  } else if (relDuration) {
    scheduledDate = relDuration.date;
    parsedTimeText = relDuration.matchedText;
    cleanedTitle = inputWithoutRepeat.replace(relDuration.matchedText, ' ').trim();
  } else if (explicitClock) {
    scheduledDate = explicitClock.date;
    parsedTimeText = explicitClock.matchedText;
    cleanedTitle = inputWithoutRepeat
      .replace(explicitClock.matchedText, ' ')
      .replace(/\b(tomorrow|today|tonight|day\s+after\s+tomorrow|in\s+the\s+morning|in\s+the\s+evening|in\s+the\s+afternoon|at\s+night)\b/gi, ' ')
      .trim();
  } else if (repeatMeta.isRecurring) {
    scheduledDate = new Date(referenceDate.getTime() + repeatMeta.intervalMs);
    parsedTimeText = `${repeatMeta.label} (next in ${repeatMeta.label.replace(/^Every\s+/i, '')})`;
  } else {
    scheduledDate = new Date(referenceDate.getTime() + 60 * 1000);
    parsedTimeText = 'in 1 minute (default)';
  }

  cleanedTitle = cleanedTitle
    .replace(/^(hey\s+ai\s*,?\s*|please\s+|can\s+you\s+|could\s+you\s+)?(urgent\s*:\s*|important\s*:\s*)?(remind\s+me\s+to\s+|remind\s+me\s+about\s+|remind\s+me\s+that\s+|remind\s+me\s+|set\s+a?\s*reminder\s+to\s+|set\s+a?\s*reminder\s+for\s+|set\s+an?\s*alarm\s+to\s+|set\s+an?\s*alarm\s+for\s+|don't\s+let\s+me\s+forget\s+to\s+|i\s+need\s+to\s+|remember\s+to\s+)/i, '')
    .replace(/\b(and\s+repeat|repeat|repeating|at|on|by|in|for|around|after)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[,\-:\s]+|[,\-:\s.]+$/g, '')
    .trim();

  if (!cleanedTitle) cleanedTitle = input;
  cleanedTitle = cleanedTitle.charAt(0).toUpperCase() + cleanedTitle.slice(1);

  return {
    title: cleanedTitle,
    scheduledAt: scheduledDate.toISOString(),
    multiTimes,
    priority,
    category,
    repeatRule,
    repeatLabel: multiTimes.length > 1 ? `${multiTimes.length}x Daily (${multiTimes.join(', ')})` : repeatMeta.label,
    actionLink,
    locationTrigger,
    assignedToEmail,
    requireProof,
    parsedTimeText
  };
}

"""Reviewed Mandarin practice references and exploratory display scoring."""

PHRASES = [
    {'id': 'dont-know', 'chinese': '我不知道', 'pinyin': 'wǒ bù zhī dào',
     'english': "I don’t know", 'note': 'It’s zhī, not zhū. Keep your lips relaxed for zhī.',
     'syllables': [
         {'hanzi': '我', 'pinyin': 'wǒ', 'phones': ['w', 'o_3'], 'tip': 'Start with rounded lips. Let wǒ dip low; it doesn’t need a big rise before bù.'},
         {'hanzi': '不', 'pinyin': 'bù', 'phones': ['b', 'u_4'], 'tip': 'Close your lips for b, then round them for u. Let bù fall firmly.'},
         {'hanzi': '知', 'pinyin': 'zhī', 'phones': ['zh', 'i_1'], 'tip': 'Curl the tongue tip slightly back for zh. Keep the lips relaxed: zhī is not the rounded zhū.'},
         {'hanzi': '道', 'pinyin': 'dào', 'phones': ['d', 'ao_4'], 'tip': 'Start with a light d, open into a, then close toward o. Give dào a clear falling tone.'}]},
    {'id': 'hello', 'chinese': '你好', 'pinyin': 'nǐ hǎo', 'english': 'Hello',
     'note': 'Written nǐ hǎo; normally spoken ní hǎo because two third tones meet.',
     'syllables': [
         {'hanzi': '你', 'pinyin': 'nǐ', 'spoken': 'ní', 'phones': ['n', 'i_2'], 'tip': 'Touch your tongue behind the upper teeth for n. In ní hǎo, let ní rise into hǎo.'},
         {'hanzi': '好', 'pinyin': 'hǎo', 'phones': ['h', 'ao_3'], 'tip': 'Use a gentle breathy h, then move from an open a toward o. Let hǎo dip low.'}]},
    {'id': 'thanks', 'chinese': '谢谢', 'pinyin': 'xiè xie', 'english': 'Thank you',
     'note': 'The second xie is light and unstressed here.',
     'syllables': [
         {'hanzi': '谢', 'pinyin': 'xiè', 'phones': ['x', 'ie_4'], 'tip': 'Keep your tongue tip down for x. Make the first xiè clear and falling.'},
         {'hanzi': '谢', 'pinyin': 'xie', 'phones': ['x', 'ie_0'], 'tip': 'Repeat x gently. Keep the second xie shorter and lighter.'}]},
    {'id': 'goodbye', 'chinese': '再见', 'pinyin': 'zài jiàn', 'english': 'Goodbye',
     'note': 'Two falling tones. Leave enough time to hear both syllables.',
     'syllables': [
         {'hanzi': '再', 'pinyin': 'zài', 'phones': ['z', 'ai_4'], 'tip': 'Keep z crisp without a big puff of air. Glide from a toward i with a falling tone.'},
         {'hanzi': '见', 'pinyin': 'jiàn', 'phones': ['j', 'ian_4'], 'tip': 'Keep the tongue tip down for j. Finish ian with your tongue touching behind the upper teeth.'}]}
]

PHRASE_BY_ID = {p['id']: p for p in PHRASES}

class InputError(Exception):
    pass

def band(value):
    # Exploratory display thresholds, NOT a calibrated pronunciation classifier.
    return 'good' if value >= -0.35 else 'close' if value >= -1.5 else 'retry'

def summarize(report, phrase):
    expected = [phone for syllable in phrase['syllables'] for phone in syllable['phones']]
    if [p['phone'] for p in report['phones']] != expected:
        raise InputError('The alignment was incomplete. Please try the whole phrase again.')
    syllables = []
    cursor = 0
    for reference in phrase['syllables']:
        phones = report['phones'][cursor:cursor + len(reference['phones'])]
        cursor += len(phones)
        sound = min(p['sound_gop'] for p in phones)
        tones = [p['tone_gop'] for p in phones if p.get('tone_gop') is not None]
        tone = min(tones) if tones else None
        duration = sum(p['duration_seconds'] for p in phones)
        # A one-frame phone or stretched alignment cannot support useful feedback.
        uncertain = duration < .12 or duration > 1.8 or any(p['duration_seconds'] < .045 for p in phones)
        sound_band = 'uncertain' if uncertain else band(sound)
        tone_band = 'uncertain' if uncertain or sound_band == 'retry' or tone is None else band(tone)
        ranked = {'good': 0, 'close': 1, 'retry': 2}
        measurable = [b for b in (sound_band, tone_band) if b != 'uncertain']
        overall = max(measurable, key=ranked.get) if measurable else 'uncertain'
        if overall == 'good' and 'uncertain' in (sound_band, tone_band):
            overall = 'uncertain'
        syllables.append({**reference, 'phones': phones, 'sound_gop': sound, 'tone_gop': tone,
                          'sound_band': sound_band, 'tone_band': tone_band,
                          'overall_band': overall,
                          'start_seconds': phones[0]['start_seconds'], 'duration_seconds': duration})
    return {'phrase_id': phrase['id'], 'syllables': syllables,
            'duration_seconds': report['duration_seconds'], 'experimental': True,
            'thresholds': {'good_min': -.35, 'close_min': -1.5,
                           'note': 'Exploratory display thresholds, not validated pass/fail cutoffs.'}}

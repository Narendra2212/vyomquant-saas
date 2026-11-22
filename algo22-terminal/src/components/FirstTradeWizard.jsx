import React, { useState, useEffect } from 'react';
import { 
  Server, Brain, Activity, Play, Rocket, 
  CheckCircle, ChevronRight, X 
} from 'lucide-react';
import { useAppState } from '../AppState';

import { token } from '../design/tokens';
import { alpha } from '../design/alpha';


const STEPS = [
  { id: 1, title: 'Connect Exchange', icon: Server, desc: 'Link Binance or Bybit' },
  { id: 2, title: 'Select Strategy', icon: Brain, desc: 'Choose a template or use AI' },
  { id: 3, title: 'Backtest', icon: Activity, desc: 'Verify historical performance' },
  { id: 4, title: 'Paper Trade', icon: Play, desc: 'Simulate with live data' },
  { id: 5, title: 'Deploy', icon: Rocket, desc: 'Go live with capital' }
];

export default function FirstTradeWizard({ onComplete }) {
  const appState = useAppState();
  
  // Try to load persisted progress.
  //
  // The value is CLAMPED to a real step, and that is not defensive habit — the unclamped
  // version crashed this component. `parseInt` returns `NaN` for any non-numeric string, and
  // the render reads `STEPS[currentStep - 1].title`, so `STEPS[NaN - 1]` is `undefined` and
  // `.title` throws a TypeError that takes the whole tree down. An out-of-range number does
  // the same: `'99'` parses fine and `STEPS[98]` is still `undefined`.
  //
  // What made it worth fixing rather than noting: `localStorage` is writable by anything on
  // this origin and it PERSISTS, so one bad value breaks the first screen a new account sees
  // on every subsequent visit, until they clear site data. There is no in-app recovery.
  const [currentStep, setCurrentStep] = useState(() => {
    const saved = parseInt(localStorage.getItem('algo22_wizard_step'), 10);
    const isRealStep = Number.isInteger(saved) && saved >= 1 && saved <= STEPS.length;
    return isRealStep ? saved : 1;
  });

  const [isVisible, setIsVisible] = useState(() => {
    return localStorage.getItem('algo22_wizard_completed') !== 'true';
  });

  useEffect(() => {
    localStorage.setItem('algo22_wizard_step', currentStep.toString());
  }, [currentStep]);

  if (!isVisible) return null;

  const handleNext = () => {
    if (currentStep < 5) {
      setCurrentStep(prev => prev + 1);
    } else {
      handleComplete();
    }
  };

  const handleComplete = () => {
    localStorage.setItem('algo22_wizard_completed', 'true');
    setIsVisible(false);
    if (onComplete) onComplete();
  };

  return (
    <div style={{
      background: token.surface.raised,
      border: `1px solid ${token.line.default}`,
      borderRadius: 12,
      padding: 24,
      marginBottom: 24,
      // Was `0 4px 20px rgba(0,0,0,0.3)`, a hand-tuned elevation. `token.shadow.raised` is
      // the declared step for a lifted surface.
      boxShadow: token.shadow.raised
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 20 }}>
        <div>
          <h2 style={{ color: token.content.primary, fontSize: token.text.section /* was 18: h2 region heading */, fontWeight: 700, marginBottom: 4 }}>First Trade Wizard</h2>
          <p style={{ color: token.content.secondary, fontSize: token.text.body /* was 13: sentence */ }}>Complete these steps to deploy your first automated strategy.</p>
        </div>
        <button 
          onClick={handleComplete}
          style={{ background: "transparent", border: "none", color: token.content.muted, cursor: "pointer", padding: 4 }}
        >
          <X size={20} />
        </button>
      </div>

      {/* Progress Bar Container */}
      <div style={{ display: "flex", justifyContent: "space-between", position: "relative", marginBottom: 32 }}>
        {/* Connecting Line */}
        <div style={{
          position: "absolute",
          top: 16,
          left: 20,
          right: 20,
          height: 2,
          background: token.surface.inset,
          zIndex: 0
        }}>
          <div style={{
            height: "100%",
            background: token.brand.base,
            width: `${((currentStep - 1) / 4) * 100}%`,
            transition: "width 0.4s ease"
          }} />
        </div>

        {/* Steps */}
        {STEPS.map((step, index) => {
          const isCompleted = step.id < currentStep;
          const isActive = step.id === currentStep;
          
          return (
            <div key={step.id} style={{ 
              display: "flex", 
              flexDirection: "column", 
              alignItems: "center", 
              zIndex: 1,
              width: 80
            }}>
              <div style={{
                width: 32,
                height: 32,
                borderRadius: "50%",
                // `undefined` is what the completed arm has always rendered: this read was
                // `C.success`, and the shim declares no `success` key, so a completed step has
                // never had a fill of its own — it shows the card surface through, and the
                // CheckCircle glyph is what tells it apart. Preserved rather than repaired,
                // because giving it a hue is a design decision and this is a retoken.
                background: isCompleted ? undefined : (isActive ? token.brand.base : token.surface.inset),
                border: `2px solid ${token.surface.raised}`,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                // `#fff` (not in the palette) split across the two arms it was already
                // covering, because they sit on different surfaces. The ACTIVE step has the
                // brand fill, so its glyph takes `content.inverse` — the treatment every
                // brand-filled control in the app uses, from the landing page's hero CTA and
                // `btn-primary` through `ds/CommandButton`. The COMPLETED step has NO fill of
                // its own (see the note above) and shows the card surface through, so it
                // takes `content.primary`, the light end of the same ramp.
                //
                // One `#fff` covering both meant the active step rendered #F0F2F5 on #00D4FF
                // — about 1.2:1, which is the one arm where the substitution is also a
                // legibility fix (#080A0E on brand is 10.7:1).
                color: isActive
                  ? token.content.inverse
                  : isCompleted
                    ? token.content.primary
                    : token.content.muted,
                marginBottom: 8,
                transition: "all 0.3s ease",
                boxShadow: isActive ? `0 0 10px ${alpha(token.brand.base, 50)}` : "none"
              }}>
                {isCompleted ? <CheckCircle size={16} /> : <step.icon size={16} />}
              </div>
              <div style={{ 
                color: isActive ? token.content.primary : token.content.muted, 
                fontSize: token.text.small /* was 11: tracker step name, 5 siblings in a row */, 
                fontWeight: isActive ? 700 : 500,
                textAlign: "center",
                fontFamily: "monospace"
              }}>
                {step.title}
              </div>
            </div>
          );
        })}
      </div>

      {/* Active Step Content */}
      <div style={{
        background: token.surface.canvas,
        border: `1px solid ${token.line.strong}`,
        borderRadius: 8,
        padding: 20,
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center"
      }}>
        <div>
          <div style={{ color: token.brand.base, fontSize: token.text.micro /* was 11: uppercase eyebrow naming the step below */, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, marginBottom: 4 }}>
            Step {currentStep} of 5
          </div>
          <h3 style={{ color: token.content.primary, fontSize: token.text.title /* was 16: h3 nested under the section heading */, fontWeight: 600, marginBottom: 4 }}>
            {STEPS[currentStep - 1].title}
          </h3>
          <p style={{ color: token.content.secondary, fontSize: token.text.body /* was 13: sentence */ }}>
            {STEPS[currentStep - 1].desc}
          </p>
        </div>
        
        <button
          onClick={handleNext}
          style={{
            background: token.brand.base,
            // `content.inverse` on a brand fill, as above and as `btn-primary` declares.
            color: token.content.inverse,
            border: "none",
            borderRadius: 6,
            padding: "8px 16px",
            fontSize: token.text.body /* was 13: control */,
            fontWeight: 600,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: 6,
            transition: "background 0.2s"
          }}
          onMouseEnter={(e) => e.target.style.background = token.brand.hover}
          onMouseLeave={(e) => e.target.style.background = token.brand.base}
        >
          {currentStep === 5 ? "Finish Setup" : "Complete Step"} <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}

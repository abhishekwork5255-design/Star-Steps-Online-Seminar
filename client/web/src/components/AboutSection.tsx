import {
  ArrowRight,
  Award,
  BookOpen,
  Building2,
  CheckCircle2,
  GraduationCap,
  HeartHandshake,
  Lightbulb,
  Target,
  Trophy,
} from "lucide-react";
import "./AboutSection.css";

const base = "/images/about";

function AboutSection() {
  return (
    <div className="about-page-sections">

      {/* ABOUT INTRO */}
      <section className="about-intro section" id="our-story">
        <div className="about-intro-grid">
          <div>
            <span className="section-tag">GET TO KNOW US</span>
            <h2>
              Empowering people through
              <span> skills, confidence & excellence.</span>
            </h2>
            <p>
              At Star Steps, we believe that education becomes truly
              meaningful when knowledge is supported by practical skills,
              confidence and the ability to make a positive impression.
            </p>
            <p>
              Our focus is on helping young people and professionals
              develop the personal and professional capabilities needed
              to pursue opportunities with confidence.
            </p>
            <a href="#our-journey" className="primary-btn">
              Discover Our Journey <ArrowRight size={18} />
            </a>
          </div>

          <div className="about-intro-card">
            <div className="about-intro-icon">
              <GraduationCap size={42} />
            </div>
            <span>OUR BELIEF</span>
            <h3>Skills create opportunities. Confidence creates impact.</h3>
            <p>
              Preparing individuals to grow, express themselves and
              move forward with purpose.
            </p>
            <div className="about-intro-watermark">STAR</div>
          </div>
        </div>
      </section>

      {/* HISTORY */}
      <section className="about-history section" id="our-journey">
        <div className="section-heading">
          <span className="section-tag">OUR STORY</span>
          <h2>A journey built on <span>transformation.</span></h2>
          <p>
            From nurturing pageant talent to preparing young people
            for professional opportunities, our journey continues
            to evolve.
          </p>
        </div>

        <div className="about-timeline">
          <article className="timeline-item">
            <span className="timeline-year">2017</span>
            <div className="timeline-content">
              <span className="timeline-icon"><BookOpen /></span>
              <h3>The Beginning of Star Steps</h3>
              <p>
                Star Steps Training Institute was established by
                Meenakshi Mathur and Rohit Sharma with the aim of
                bringing lasting transformation in the personal
                and professional development of educated youth.
              </p>
            </div>
          </article>

          <article className="timeline-item">
            <span className="timeline-year">Early Journey</span>
            <div className="timeline-content">
              <span className="timeline-icon"><Trophy /></span>
              <h3>Beauty Pageant & Personality Development</h3>
              <p>
                Beginning as a beauty pageant training institute,
                Star Steps contributed to nurturing national and
                international pageant title winners, fashion models,
                actors and emerging personalities.
              </p>
            </div>
          </article>

          <article className="timeline-item">
            <span className="timeline-year">Expansion</span>
            <div className="timeline-content">
              <span className="timeline-icon"><Building2 /></span>
              <h3>Corporate Training</h3>
              <p>
                The institute expanded into corporate training,
                sales and marketing workshops, extending its focus
                towards professional growth and workplace skills.
              </p>
            </div>
          </article>

          <article className="timeline-item">
            <span className="timeline-year">2023</span>
            <div className="timeline-content">
              <span className="timeline-icon"><GraduationCap /></span>
              <h3>Aviation & Hospitality Training</h3>
              <p>
                Star Steps opened its doors to train young people
                aspiring to pursue careers in airports, airlines
                and the hospitality industry.
              </p>
            </div>
          </article>
        </div>
      </section>

      {/* FOUNDERS */}
      <section className="about-founders section" id="founders">
        <div className="section-heading">
          <span className="section-tag">THE PEOPLE BEHIND STAR STEPS</span>
          <h2>Meet our <span>founders.</span></h2>
          <p>
            Leadership shaped by experience, passion and a commitment
            to helping individuals discover their potential.
          </p>
        </div>

        <div className="founders-grid">
          <article className="founder-card">
            <div className="founder-image-wrap">
              <img
                src={`${base}/founders/meenakshi-mathur.jpg`}
                alt="Meenakshi Mathur, Co-founder of Star Steps"
                loading="lazy"
              />
              <span className="founder-number">01</span>
            </div>
            <div className="founder-info">
              <span className="section-tag">FOUNDER</span>
              <h3>Meenakshi Mathur</h3>
              <p className="founder-credentials">
                Mrs Universe Famous 2016 | Mrs Asia Pacific Universe
              </p>
              <p>
                An international beauty pageant trainer, Meenakshi
                Mathur has been recognised for her voice, confident
                pronunciation and mastery of the art of presentation.
              </p>
              <p>
                A recipient of the All India Young Scientist Award
                and a postgraduate in Microbiology, she has also
                established herself as a fashion model and master
                of ceremonies.
              </p>
              <p>
                Her passion for excellence inspires individuals
                to develop their confidence and become the best
                version of themselves.
              </p>
            </div>
          </article>

          <article className="founder-card">
            <div className="founder-image-wrap">
              <img
                src={`${base}/founders/rohit-sharma.jpg`}
                alt="Rohit Sharma, Co-founder of Star Steps"
                loading="lazy"
              />
              <span className="founder-number">02</span>
            </div>
            <div className="founder-info">
              <span className="section-tag">FOUNDER</span>
              <h3>Rohit Sharma</h3>
              <p className="founder-credentials">
                Engineering | Sales | Marketing
              </p>
              <p>
                With over 25 years of professional experience
                associated with organisations such as LG,
                Nestlé and Coca-Cola, Rohit Sharma brings
                valuable industry exposure.
              </p>
              <p>
                His approach emphasises the importance of personal
                branding, professional communication and creating
                a positive first impression.
              </p>
              <p>
                He advocates the importance of making a meaningful
                impression within the first 10 seconds.
              </p>
            </div>
          </article>
        </div>
      </section>

      {/* INAUGURATION */}
      <section className="about-inauguration section" id="inauguration">
        <div className="section-heading">
          <span className="section-tag">MOMENTS THAT MATTER</span>
          <h2>A journey worth <span>celebrating.</span></h2>
          <p>
            A glimpse into the people and moments that are part
            of the Star Steps journey.
          </p>
        </div>

        <div className="inauguration-gallery">
          <figure className="gallery-main">
            <img
              src={`${base}/inauguration/inauguration-main.jpg`}
              alt="Star Steps inauguration"
              loading="lazy"
            />
            <figcaption>
              <span>OUR JOURNEY</span>
              <strong>A memorable beginning</strong>
            </figcaption>
          </figure>

          <figure className="gallery-secondary">
            <img
              src={`${base}/inauguration/event-01.jpg`}
              alt="Star Steps event photograph"
              loading="lazy"
            />
            <figcaption>
              <span>STAR STEPS</span>
              <strong>Building memories together</strong>
            </figcaption>
          </figure>
        </div>
      </section>

      {/* VISION AND MISSION */}
      <section className="about-vision section" id="vision">
        <div className="section-heading">
          <span className="section-tag">WHAT DRIVES US</span>
          <h2>Our vision & <span>mission.</span></h2>
        </div>

        <div className="vision-grid">
          <article className="vision-card vision-primary">
            <div className="vision-icon"><Target size={30} /></div>
            <span>OUR VISION</span>
            <h3>Empowering the next generation to excel.</h3>
            <p>
              Being a leader in the fields of beauty pageants,
              aviation, hospitality and corporate training, we
              strive to empower students and professionals with
              a passion for excellence through world-class training.
            </p>
          </article>

          <article className="vision-card">
            <div className="vision-icon"><Lightbulb size={30} /></div>
            <span>OUR MISSION</span>
            <h3>Turning potential into professional confidence.</h3>
            <p>
              Through cutting-edge methodologies, experienced
              faculty and a dynamic learning environment, we aim
              to foster discipline, professionalism and confidence
              while shaping the future of India's young generation.
            </p>
          </article>

          <article className="vision-card">
            <div className="vision-icon"><HeartHandshake size={30} /></div>
            <span>OUR VALUES</span>
            <h3>Excellence in every step.</h3>
            <p>
              We believe in continuous learning, confident
              communication, personal development and helping
              individuals recognise and strengthen their abilities.
            </p>
          </article>
        </div>
      </section>

      {/* AFFILIATIONS */}
      <section className="about-certifications section" id="affiliations">
        <div className="section-heading">
          <span className="section-tag">RECOGNITION & AFFILIATION</span>
          <h2>Our affiliations & <span>certifications.</span></h2>
          <p>
            Explore the affiliation documentation associated
            with Star Steps Institute.
          </p>
        </div>

        <div className="certificate-layout">
          <div className="certificate-info">
            <span className="certificate-icon"><Award size={32} /></span>
            <h3>Aerospace and Aviation Sector Skill Council</h3>
            <p>
              Star Steps Institute has received an affiliation
              certificate from the Aerospace and Aviation Sector
              Skill Council (AASSC) for job roles stipulated
              in its MoU.
            </p>
            <div className="certificate-meta">
              <div><span>Certificate number</span><strong>AASSC/ATP/25-26/23</strong></div>
              <div><span>Issue date</span><strong>01 April 2025</strong></div>
              <div><span>Expiry date</span><strong>31 March 2026</strong></div>
            </div>
            <p className="certificate-note">
              This certificate is displayed as historical affiliation
              documentation. Please verify renewal status before
              relying on it as evidence of current affiliation.
            </p>
          </div>

          <div className="certificate-image">
            <img
              src={`${base}/certifications/aassc.jpg`}
              alt="Star Steps AASSC affiliation certificate"
              loading="lazy"
            />
          </div>
        </div>

        <div className="affiliation-note">
          <CheckCircle2 size={20} />
          <p>
            We value professional standards, structured learning
            and meaningful industry exposure.
          </p>
        </div>
      </section>

      {/* ACHIEVEMENTS */}
      <section className="about-achievements section" id="achievements">
        <div className="section-heading">
          <span className="section-tag">OUR ACHIEVEMENTS</span>
          <h2>Celebrating <span>excellence.</span></h2>
          <p>
            Our journey has been shaped by the achievements
            and accomplishments of the people we have worked with.
          </p>
        </div>

        <div className="achievement-grid">
          <div className="achievement-image">
            <img
              src={`${base}/achievements/award-01.jpg`}
              alt="Star Steps achievement and award"
              loading="lazy"
            />
          </div>
          <div className="achievement-content">
            <span className="achievement-icon"><Trophy size={30} /></span>
            <h3>Every achievement begins with the courage to grow.</h3>
            <p>
              From pageant achievements and personality development
              to professional training, we celebrate the dedication,
              ambition and progress of individuals.
            </p>
            <div className="achievement-points">
              <span><CheckCircle2 /> Personal development</span>
              <span><CheckCircle2 /> Professional growth</span>
              <span><CheckCircle2 /> Confidence and communication</span>
            </div>
          </div>
        </div>
      </section>

      {/* STUDENT COMMUNITY - NO FABRICATED TESTIMONIALS */}
      <section className="about-students section" id="student-stories">
        <div className="students-layout">
          <div className="students-image">
            <img
              src={`${base}/students/student-01.jpg`}
              alt="Star Steps student community"
              loading="lazy"
            />
          </div>
          <div className="students-content">
            <span className="section-tag">THE NEXT GENERATION</span>
            <h2>Every student has a story. <span>Every journey matters.</span></h2>
            <p>
              We believe that every individual has unique strengths
              and potential. Our focus is on creating learning
              experiences that encourage students to express
              themselves, build confidence and explore new
              opportunities.
            </p>
            <a href="#register" className="primary-btn">
              Start Your Journey <ArrowRight size={18} />
            </a>
          </div>
        </div>
      </section>

      {/* FINAL CTA */}
      <section className="about-final-cta">
        <div>
          <span className="section-tag">YOUR FUTURE STARTS HERE</span>
          <h2>Take the next step towards your potential.</h2>
          <p>
            Explore the opportunities and learning experiences
            waiting for you at Star Steps.
          </p>
        </div>
        <a href="#register" className="primary-btn">
          Connect With Us <ArrowRight size={18} />
        </a>
      </section>

    </div>
  );
}

export default AboutSection;
